import { isAllowed } from './allowlist.js';
import type { Role } from './auth.js';
import { authenticate } from './auth.js';
import type { Command } from './commands.js';
import { parseCommand } from './commands.js';
import type { Config, Env } from './config.js';
import { bridgeState, parseConfig, writeState, writeTokenOf } from './config.js';
import type { BridgeError } from './errors.js';
import { errorResponse, jsonResponse } from './errors.js';
import { parseJson } from './json.js';
import type { Result } from './result.js';
import { err } from './result.js';
import type { DeviceId } from './routes.js';
import { parseRoute } from './routes.js';
import type { Dependencies as UpstreamDependencies } from './switchbot.js';
import { callSwitchBot, sendCommand } from './switchbot.js';

/**
 * The request pipeline, in the order the decisions were made:
 *
 * 1. The global kill switch, before anything. A disabled bridge
 *    answers every path, `/health` included, with the same honest 503.
 * 2. `/health`, the one unauthenticated route, which says that the
 *    Worker is up and nothing else — no route map, no account, no
 *    hint of what is configured.
 * 3. Configuration, then authentication. Everything else is behind a
 *    bearer token, unknown paths included, so an unauthenticated
 *    caller cannot learn which paths exist. Authentication yields a
 *    role, and the roles do not nest.
 * 4. The route allow-list. A read is one signed upstream read, its
 *    query string never forwarded. A command passes the write kill
 *    switch, the write configuration, the role, a small strict body,
 *    and the (device, command) allow-list before anything is signed.
 *
 * Anything unexpected is caught at the outer boundary and answered
 * with a bare 500. Reads log nothing. A command that was parsed logs
 * exactly one structured line — device, command name, result — which
 * by construction cannot carry a token or a parameter; operating a
 * home with no record at all would be its own kind of carelessness.
 */

export type Dependencies = UpstreamDependencies & {
  /** One structured line per parsed command. Never called for reads. */
  readonly log: (line: string) => void;
};

const MAXIMUM_COMMAND_BODY_BYTES = 1024;

const isJsonContentType = (header: string | null): boolean =>
  header !== null && (header.split(';')[0] ?? '').trim().toLowerCase() === 'application/json';

/**
 * The command body, bounded before it is parsed. A declared length
 * over the cap is refused unread; the bytes are then counted anyway,
 * because a header is a claim. Invalid UTF-8 is an invalid command,
 * not a replacement-character guessing game.
 */
const readCommandBody = async (request: Request): Promise<Result<Command, BridgeError>> => {
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return err({ kind: 'unsupported_media_type' });
  }
  const declared = Number(request.headers.get('content-length'));
  if (Number.isInteger(declared) && declared > MAXIMUM_COMMAND_BODY_BYTES) {
    return err({ kind: 'body_too_large' });
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAXIMUM_COMMAND_BODY_BYTES) return err({ kind: 'body_too_large' });
  const text = ((): string | undefined => {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    } catch {
      return undefined;
    }
  })();
  return text === undefined ? err({ kind: 'invalid_command' }) : parseCommand(parseJson(text));
};

const logWrite = (
  dependencies: Dependencies,
  deviceId: DeviceId,
  command: Command,
  result: string,
): void => {
  dependencies.log(
    JSON.stringify({ event: 'nephele_write', deviceId, command: command.kind, result }),
  );
};

const handleCommand = async (
  dependencies: Dependencies,
  request: Request,
  env: Env,
  config: Config,
  role: Role,
  deviceId: DeviceId,
): Promise<Response> => {
  if (writeState(env) === 'disabled') return errorResponse({ kind: 'write_disabled' });
  if (config.write.kind !== 'configured') {
    return errorResponse({ kind: 'write_not_configured' });
  }
  if (role !== 'write') return errorResponse({ kind: 'insufficient_role' });

  const command = await readCommandBody(request);
  if (!command.ok) return errorResponse(command.error);

  if (!isAllowed(config.write.allowlist, deviceId, command.value)) {
    logWrite(dependencies, deviceId, command.value, 'command_not_allowed');
    return errorResponse({ kind: 'command_not_allowed' });
  }

  const sent = await sendCommand(dependencies)(config, deviceId, command.value);
  if (!sent.ok) {
    logWrite(dependencies, deviceId, command.value, sent.error.kind);
    return errorResponse(sent.error);
  }
  logWrite(dependencies, deviceId, command.value, 'sent');
  // Sent, and accepted by the vendor. Not "done": nothing in the
  // vendor's answer says a device acted, and an infrared device
  // cannot be asked. Verification is a status read, where one exists.
  return jsonResponse(
    200,
    JSON.stringify({
      sent: true,
      deviceId,
      command: command.value.kind,
      vendorStatusCode: sent.value,
    }),
  );
};

const handle = async (
  dependencies: Dependencies,
  request: Request,
  env: Env,
): Promise<Response> => {
  if (bridgeState(env) === 'disabled') return errorResponse({ kind: 'bridge_disabled' });

  const { pathname } = new URL(request.url);
  if (pathname === '/health') {
    return request.method === 'GET'
      ? jsonResponse(200, '{"status":"ok"}')
      : errorResponse({ kind: 'method_not_allowed', allow: 'GET' });
  }

  const config = parseConfig(env);
  if (!config.ok) return errorResponse(config.error);

  const authenticated = await authenticate(
    request.headers.get('authorization'),
    config.value.bridgeToken,
    writeTokenOf(config.value.write),
  );
  if (!authenticated.ok) return errorResponse(authenticated.error);

  const route = parseRoute(request.method, pathname);
  if (!route.ok) return errorResponse(route.error);

  if (route.value.kind === 'commands') {
    return handleCommand(
      dependencies,
      request,
      env,
      config.value,
      authenticated.value,
      route.value.deviceId,
    );
  }
  if (authenticated.value !== 'read') return errorResponse({ kind: 'insufficient_role' });

  const answer = await callSwitchBot(dependencies)(config.value, route.value);
  return answer.ok ? jsonResponse(200, answer.value) : errorResponse(answer.error);
};

export const createHandler =
  (dependencies: Dependencies) =>
  async (request: Request, env: Env): Promise<Response> => {
    try {
      return await handle(dependencies, request, env);
    } catch {
      return errorResponse({ kind: 'internal_error' });
    }
  };

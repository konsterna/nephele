import { authenticate } from './auth.js';
import type { Env } from './config.js';
import { bridgeState, parseConfig } from './config.js';
import { errorResponse, jsonResponse } from './errors.js';
import { parseRoute } from './routes.js';
import type { Dependencies } from './switchbot.js';
import { callSwitchBot } from './switchbot.js';

/**
 * The request pipeline, in the order the decisions were made:
 *
 * 1. The kill switch, before anything. A disabled bridge answers
 *    every path, `/health` included, with the same honest 503.
 * 2. `/health`, the one unauthenticated route, which says that the
 *    Worker is up and nothing else — no route map, no account, no
 *    hint of what is configured.
 * 3. Configuration, then authentication. Everything else is behind
 *    the bearer token, unknown paths included, so an unauthenticated
 *    caller cannot learn which paths exist.
 * 4. The allow-list, then one signed upstream read. The query string
 *    is never forwarded; none of the three reads takes one.
 *
 * Anything unexpected is caught at the outer boundary and answered
 * with a bare 500. The code logs nothing of its own: a bridge whose
 * whole job is holding credentials should have no log line that
 * could carry one. Cloudflare's own request logs still show the 500.
 */

export type { Dependencies };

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
      : errorResponse({ kind: 'method_not_allowed' });
  }

  const config = parseConfig(env);
  if (!config.ok) return errorResponse(config.error);

  const authenticated = await authenticate(
    request.headers.get('authorization'),
    config.value.bridgeToken,
  );
  if (!authenticated.ok) return errorResponse(authenticated.error);

  const route = parseRoute(request.method, pathname);
  if (!route.ok) return errorResponse(route.error);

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

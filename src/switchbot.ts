import type { Command } from './commands.js';
import { vendorCommandBody } from './commands.js';
import type { Config } from './config.js';
import type { BridgeError, VendorDetail } from './errors.js';
import { isRecord, parseJson } from './json.js';
import type { Result } from './result.js';
import { err, ok } from './result.js';
import type { DeviceId, ReadRoute } from './routes.js';

/**
 * The one upstream this bridge talks to, and how.
 *
 * The host is a constant, not configuration: nothing an operator can
 * set will point signed requests anywhere else. Requests are signed
 * the way SwitchBot's API v1.1 documents, given ten seconds, and
 * never retried — a read that failed is the caller's to repeat, a
 * command that may have executed is nobody's to repeat blindly, and a
 * bridge that retries on its own spends the account's daily quota
 * deciding for it. Redirects are not followed; a 3xx from a fixed API
 * host is an error, not an instruction.
 */

const API_BASE = 'https://api.switch-bot.com/v1.1';
const TIMEOUT_MILLISECONDS = 10_000;
const VENDOR_MESSAGE_LIMIT = 200;

/** The slice of `fetch` the bridge uses, so tests inject a fake. */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export type Dependencies = {
  readonly fetch: FetchFn;
  /** Milliseconds since the epoch, UTC. */
  readonly now: () => number;
  readonly nonce: () => string;
};

const upstreamPath = (route: ReadRoute): string => {
  switch (route.kind) {
    case 'devices':
      return '/devices';
    case 'scenes':
      return '/scenes';
    case 'deviceStatus':
      // The id was already parsed into a shape with nothing to encode;
      // encoding anyway keeps this function safe on its own terms.
      return `/devices/${encodeURIComponent(route.deviceId)}/status`;
  }
};

/**
 * SwitchBot's signature: Base64(HMAC-SHA256(secret, token + t + nonce)),
 * where `t` is the current time in milliseconds and `nonce` is unique
 * per request.
 */
const sign = async (
  config: Config,
  timestamp: string,
  nonce: string,
): Promise<string> => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(config.switchbotSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${config.switchbotToken}${timestamp}${nonce}`),
  );
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
};

/**
 * What may be repeated from a vendor error body: its numeric
 * `statusCode` and a length-capped `message`, when they are exactly
 * those types. Everything else in the body stays upstream.
 */
const vendorDetail = (status: number, body: unknown): VendorDetail => {
  const statusCode = isRecord(body) ? body['statusCode'] : undefined;
  const message = isRecord(body) ? body['message'] : undefined;
  return {
    status,
    statusCode:
      typeof statusCode === 'number' && Number.isInteger(statusCode) ? statusCode : undefined,
    message: typeof message === 'string' ? message.slice(0, VENDOR_MESSAGE_LIMIT) : undefined,
  };
};

const vendorFailure = (status: number, body: unknown): BridgeError => {
  const vendor = vendorDetail(status, body);
  if (status === 401 || status === 403) return { kind: 'vendor_auth_error', vendor };
  if (status === 429) return { kind: 'vendor_rate_limited', vendor };
  if (status >= 500) return { kind: 'vendor_server_error', vendor };
  return { kind: 'vendor_error', vendor };
};

const errorName = (value: unknown): string | undefined =>
  typeof value === 'object' &&
  value !== null &&
  'name' in value &&
  typeof value.name === 'string'
    ? value.name
    : undefined;

/**
 * What can be asked of SwitchBot: a read, or one command. Two shapes,
 * not one shape with a flag, because their failure meanings differ —
 * a read that timed out did nothing, a command that timed out may
 * have done something.
 */
type UpstreamRequest =
  | { readonly kind: 'read'; readonly path: string }
  | { readonly kind: 'command'; readonly path: string; readonly body: string };

const transportFailure = (request: UpstreamRequest, cause: unknown): BridgeError => {
  switch (request.kind) {
    case 'command':
      // Timeout, dropped connection, anything after the request left:
      // the bridge cannot tell an unexecuted command from an executed
      // one whose answer was lost, so it says so and never resends.
      return { kind: 'command_outcome_unknown' };
    case 'read': {
      const name = errorName(cause);
      return {
        kind:
          name === 'TimeoutError' || name === 'AbortError'
            ? 'vendor_timeout'
            : 'vendor_unreachable',
      };
    }
  }
};

const callUpstream = async (
  dependencies: Dependencies,
  config: Config,
  request: UpstreamRequest,
): Promise<Result<{ readonly status: number; readonly text: string }, BridgeError>> => {
  const timestamp = String(dependencies.now());
  const nonce = dependencies.nonce();
  const signature = await sign(config, timestamp, nonce);
  try {
    const response = await dependencies.fetch(`${API_BASE}${request.path}`, {
      method: request.kind === 'read' ? 'GET' : 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
      headers: {
        authorization: config.switchbotToken,
        sign: signature,
        t: timestamp,
        nonce,
        // The charset spelling is the vendor's own documented one.
        ...(request.kind === 'command'
          ? { 'content-type': 'application/json; charset=utf8' }
          : {}),
      },
      ...(request.kind === 'command' ? { body: request.body } : {}),
    });
    return ok({ status: response.status, text: await response.text() });
  } catch (cause) {
    return err(transportFailure(request, cause));
  }
};

const isSuccess = (status: number, body: unknown): boolean =>
  status === 200 && isRecord(body) && body['statusCode'] === 100;

/**
 * One signed read. On success the vendor's JSON is returned byte for
 * byte — this bridge moves credentials, it does not remodel someone
 * else's API — but only after the body has been shown to be the
 * success envelope SwitchBot documents (HTTP 200, `statusCode` 100),
 * because SwitchBot also reports failures inside an HTTP 200.
 */
export const callSwitchBot =
  (dependencies: Dependencies) =>
  async (config: Config, route: ReadRoute): Promise<Result<string, BridgeError>> => {
    const answer = await callUpstream(dependencies, config, {
      kind: 'read',
      path: upstreamPath(route),
    });
    if (!answer.ok) return answer;
    const { status, text } = answer.value;
    const body = parseJson(text);
    return isSuccess(status, body) ? ok(text) : err(vendorFailure(status, body));
  };

/**
 * One signed command, sent exactly once. Success here means the
 * vendor accepted it (`statusCode` 100) — the vendor nowhere promises
 * that a device has physically acted, and an infrared device cannot
 * even be asked — so the result is the bare status code, and the
 * handler words the response as sent, never as effective. No retry
 * exists in this file to switch off.
 */
export const sendCommand =
  (dependencies: Dependencies) =>
  async (
    config: Config,
    deviceId: DeviceId,
    command: Command,
  ): Promise<Result<number, BridgeError>> => {
    const answer = await callUpstream(dependencies, config, {
      kind: 'command',
      path: `/devices/${encodeURIComponent(deviceId)}/commands`,
      body: JSON.stringify(vendorCommandBody(command)),
    });
    if (!answer.ok) return answer;
    const { status, text } = answer.value;
    const body = parseJson(text);
    return isSuccess(status, body) ? ok(100) : err(vendorFailure(status, body));
  };

import type { Config } from './config.js';
import type { BridgeError, VendorDetail } from './errors.js';
import type { Result } from './result.js';
import { err, ok } from './result.js';
import type { Route } from './routes.js';

/**
 * The one upstream this bridge talks to, and how.
 *
 * The host is a constant, not configuration: nothing an operator can
 * set will point signed requests anywhere else. Requests are signed
 * the way SwitchBot's API v1.1 documents, given ten seconds, and
 * never retried — a read that failed is the caller's to repeat, and a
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

const upstreamPath = (route: Route): string => {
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseJson = (text: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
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
 * One signed read. On success the vendor's JSON is returned byte for
 * byte — this bridge moves credentials, it does not remodel someone
 * else's API — but only after the body has been shown to be the
 * success envelope SwitchBot documents (HTTP 200, `statusCode` 100),
 * because SwitchBot also reports failures inside an HTTP 200.
 */
export const callSwitchBot =
  (dependencies: Dependencies) =>
  async (config: Config, route: Route): Promise<Result<string, BridgeError>> => {
    const timestamp = String(dependencies.now());
    const nonce = dependencies.nonce();
    const signature = await sign(config, timestamp, nonce);
    const answer = await (async (): Promise<
      Result<{ readonly status: number; readonly text: string }, BridgeError>
    > => {
      try {
        const response = await dependencies.fetch(`${API_BASE}${upstreamPath(route)}`, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
          headers: {
            authorization: config.switchbotToken,
            sign: signature,
            t: timestamp,
            nonce,
          },
        });
        return ok({ status: response.status, text: await response.text() });
      } catch (cause) {
        const name = errorName(cause);
        return err({
          kind:
            name === 'TimeoutError' || name === 'AbortError'
              ? 'vendor_timeout'
              : 'vendor_unreachable',
        });
      }
    })();
    if (!answer.ok) return answer;
    const { status, text } = answer.value;
    const body = parseJson(text);
    return status === 200 && isRecord(body) && body['statusCode'] === 100
      ? ok(text)
      : err(vendorFailure(status, body));
  };

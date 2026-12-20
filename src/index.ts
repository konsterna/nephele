import type { Env } from './config.js';
import { createHandler } from './handler.js';

/**
 * The Worker entry point: the real clock, a fresh nonce per request,
 * and the platform fetch, wired into the tested handler. This file is
 * the only place the bridge touches a global.
 */
const handler = createHandler({
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  nonce: () => crypto.randomUUID(),
});

export default {
  fetch: (request: Request, env: Env): Promise<Response> => handler(request, env),
} satisfies ExportedHandler<Env>;

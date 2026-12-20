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
  // The one log line the bridge writes, per parsed command. Its shape
  // is fixed in the handler and cannot carry a secret or a parameter.
  log: (line) => {
    console.log(line);
  },
});

export default {
  fetch: (request: Request, env: Env): Promise<Response> => handler(request, env),
} satisfies ExportedHandler<Env>;

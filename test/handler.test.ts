import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { Env } from '../src/config.js';
import { createHandler } from '../src/handler.js';

/**
 * End-to-end tests of the handler with the upstream fetch injected as a
 * fake. No network is touched and every secret below is invented for
 * these tests.
 */

const BRIDGE_TOKEN = 'test-bridge-token-0123456789abcdef';
const SWITCHBOT_TOKEN = 'fake-switchbot-token';
const SWITCHBOT_SECRET = 'fake-switchbot-secret';
const NOW = 1_700_000_000_000;
const NONCE = '00000000-0000-4000-8000-000000000001';

const env: Env = {
  SWITCHBOT_TOKEN,
  SWITCHBOT_SECRET,
  NEPHELE_TOKEN: BRIDGE_TOKEN,
  NEPHELE_DISABLED: 'false',
};

type Call = { url: string; init: RequestInit };

type Upstream = (url: string, init: RequestInit) => Promise<Response>;

const successBody = '{"statusCode":100,  "body":{"deviceList":[]}, "message":"success"}';

const okUpstream: Upstream = () =>
  Promise.resolve(
    new Response(successBody, { status: 200, headers: { 'content-type': 'text/html' } }),
  );

const makeHandler = (upstream: Upstream = okUpstream) => {
  const calls: Call[] = [];
  const handler = createHandler({
    fetch: (url, init) => {
      calls.push({ url, init });
      return upstream(url, init);
    },
    now: () => NOW,
    nonce: () => NONCE,
    log: () => undefined,
  });
  return { calls, handler };
};

const request = (path: string, init: RequestInit = {}): Request =>
  new Request(`https://bridge.example${path}`, init);

const authorized = (path: string, method = 'GET'): Request =>
  request(path, { method, headers: { authorization: `Bearer ${BRIDGE_TOKEN}` } });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const errorOf = async (response: Response): Promise<Record<string, unknown>> => {
  const body: unknown = await response.json();
  if (!isRecord(body) || !isRecord(body['error'])) {
    throw new Error(`expected an error body, got: ${JSON.stringify(body)}`);
  }
  expect(typeof body['error']['message']).toBe('string');
  expect(body['error']['message']).not.toBe('');
  return body['error'];
};

const expectSecurityHeaders = (response: Response): void => {
  expect(response.headers.get('content-type')).toBe('application/json');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('access-control-allow-origin')).toBeNull();
};

describe('health', () => {
  it('answers unauthenticated, with nothing but the status', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(request('/health'), env);
    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
    expect(await response.text()).toBe('{"status":"ok"}');
    expect(calls).toHaveLength(0);
  });

  it('answers even before any secret is configured', async () => {
    const { handler } = makeHandler();
    const response = await handler(request('/health'), {});
    expect(response.status).toBe(200);
  });

  it('rejects other methods', async () => {
    const { handler } = makeHandler();
    const response = await handler(request('/health', { method: 'POST' }), env);
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    expect((await errorOf(response))['code']).toBe('method_not_allowed');
  });
});

describe('kill switch', () => {
  const disabled: Env = { ...env, NEPHELE_DISABLED: 'true' };

  it('makes health answer 503 honestly', async () => {
    const { handler } = makeHandler();
    const response = await handler(request('/health'), disabled);
    expect(response.status).toBe(503);
    expectSecurityHeaders(response);
    expect((await errorOf(response))['code']).toBe('bridge_disabled');
  });

  it('stops authorized requests before the vendor', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(authorized('/switchbot/devices'), disabled);
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('bridge_disabled');
    expect(calls).toHaveLength(0);
  });

  it('is checked before authentication', async () => {
    const { handler } = makeHandler();
    const response = await handler(request('/switchbot/devices'), disabled);
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('bridge_disabled');
  });
});

describe('configuration', () => {
  it('answers 503 not_configured when secrets are missing', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(authorized('/switchbot/devices'), {});
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('not_configured');
    expect(calls).toHaveLength(0);
  });

  it('refuses an absurdly short bridge token', async () => {
    const { handler } = makeHandler();
    const response = await handler(authorized('/switchbot/devices'), {
      ...env,
      NEPHELE_TOKEN: 'short',
    });
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('not_configured');
  });
});

describe('authentication', () => {
  it.each([
    ['no header', {}],
    ['a wrong token', { authorization: 'Bearer wrong-token-0123456789abcdefghij' }],
    ['a malformed header', { authorization: BRIDGE_TOKEN }],
    ['the wrong scheme', { authorization: `Basic ${BRIDGE_TOKEN}` }],
    ['an empty token', { authorization: 'Bearer ' }],
    ['a token with a space in it', { authorization: `Bearer ${BRIDGE_TOKEN} extra` }],
  ])('rejects %s with 401 and never calls the vendor', async (_label, headers) => {
    const { calls, handler } = makeHandler();
    const response = await handler(request('/switchbot/devices', { headers }), env);
    expect(response.status).toBe(401);
    expectSecurityHeaders(response);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
    const text = await response.text();
    expect(text).toContain('"unauthorized"');
    expect(text).not.toContain(BRIDGE_TOKEN);
    expect(text).not.toContain(SWITCHBOT_TOKEN);
    expect(text).not.toContain(SWITCHBOT_SECRET);
    expect(calls).toHaveLength(0);
  });

  it('does not reveal the route map to unauthenticated callers', async () => {
    const { handler } = makeHandler();
    const statuses = await Promise.all(
      ['/', '/switchbot', '/nope', '/switchbot/devices/x/commands'].map(async (path) =>
        (await handler(request(path), env)).status,
      ),
    );
    expect(statuses).toEqual([401, 401, 401, 401]);
    const wrongMethod = await handler(request('/switchbot/devices', { method: 'POST' }), env);
    expect(wrongMethod.status).toBe(401);
  });

  it('accepts the scheme case-insensitively, as HTTP requires', async () => {
    const { handler } = makeHandler();
    const response = await handler(
      request('/switchbot/devices', { headers: { authorization: `bearer ${BRIDGE_TOKEN}` } }),
      env,
    );
    expect(response.status).toBe(200);
  });
});

describe('routing', () => {
  it.each(['/', '/switchbot', '/nope', '/switchbot/devices/', '/switchbot/scenes/x/execute'])(
    'answers 404 for the unknown authorized path %s',
    async (path) => {
      const { calls, handler } = makeHandler();
      const response = await handler(authorized(path), env);
      expect(response.status).toBe(404);
      expect((await errorOf(response))['code']).toBe('not_found');
      expect(calls).toHaveLength(0);
    },
  );

  it.each(['POST', 'PUT', 'DELETE', 'HEAD'])(
    'answers 405 for %s on a known path',
    async (method) => {
      const { calls, handler } = makeHandler();
      const response = await handler(authorized('/switchbot/devices', method), env);
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET');
      expect(calls).toHaveLength(0);
    },
  );

  it.each(['/switchbot/devices/bad.id/status', '/switchbot/devices/a%2Fb/status'])(
    'answers 400 for the malformed device id in %s',
    async (path) => {
      const { calls, handler } = makeHandler();
      const response = await handler(authorized(path), env);
      expect(response.status).toBe(400);
      expect((await errorOf(response))['code']).toBe('invalid_device_id');
      expect(calls).toHaveLength(0);
    },
  );
});

describe('upstream calls', () => {
  it('signs the request exactly as SwitchBot documents', async () => {
    const { calls, handler } = makeHandler();
    await handler(authorized('/switchbot/devices'), env);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) throw new Error('no upstream call');
    expect(call.url).toBe('https://api.switch-bot.com/v1.1/devices');
    expect(call.init.method).toBe('GET');
    expect(call.init.redirect).toBe('manual');
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(call.init.headers);
    expect(headers.get('authorization')).toBe(SWITCHBOT_TOKEN);
    expect(headers.get('t')).toBe(String(NOW));
    expect(headers.get('nonce')).toBe(NONCE);
    // Independently computed: Base64(HMAC-SHA256(secret, token + t + nonce)).
    const expected = createHmac('sha256', SWITCHBOT_SECRET)
      .update(`${SWITCHBOT_TOKEN}${String(NOW)}${NONCE}`)
      .digest('base64');
    expect(headers.get('sign')).toBe(expected);
  });

  it('returns the vendor body unchanged, under our own headers', async () => {
    const { handler } = makeHandler();
    const response = await handler(authorized('/switchbot/devices'), env);
    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
    expect(await response.text()).toBe(successBody);
  });

  it('never forwards the query string', async () => {
    const { calls, handler } = makeHandler();
    await handler(authorized('/switchbot/devices?admin=true&x=1'), env);
    expect(calls[0]?.url).toBe('https://api.switch-bot.com/v1.1/devices');
  });

  it('maps scenes and device status to their fixed upstream paths', async () => {
    const { calls, handler } = makeHandler();
    await handler(authorized('/switchbot/scenes'), env);
    await handler(authorized('/switchbot/devices/ABC123-def_456/status'), env);
    expect(calls.map((call) => call.url)).toEqual([
      'https://api.switch-bot.com/v1.1/scenes',
      'https://api.switch-bot.com/v1.1/devices/ABC123-def_456/status',
    ]);
  });
});

describe('vendor failures', () => {
  const vendorResponds = (status: number, body: string | null): Upstream =>
    () =>
      Promise.resolve(new Response(body, { status }));

  it.each([
    [401, 'vendor_auth_error'],
    [403, 'vendor_auth_error'],
    [429, 'vendor_rate_limited'],
    [500, 'vendor_server_error'],
    [503, 'vendor_server_error'],
    [400, 'vendor_error'],
    [404, 'vendor_error'],
    [201, 'vendor_error'],
  ])('maps vendor HTTP %i to 502 %s', async (status, code) => {
    const { handler } = makeHandler(
      vendorResponds(status, '{"statusCode":190,"message":"nope"}'),
    );
    const response = await handler(authorized('/switchbot/devices'), env);
    expect(response.status).toBe(502);
    expectSecurityHeaders(response);
    const error = await errorOf(response);
    expect(error['code']).toBe(code);
    expect(error['vendorStatus']).toBe(status);
    expect(error['vendorStatusCode']).toBe(190);
    expect(error['vendorMessage']).toBe('nope');
  });

  it('treats a redirect as a vendor error instead of following it', async () => {
    const { handler } = makeHandler(() =>
      Promise.resolve(
        new Response(null, { status: 302, headers: { location: 'https://example.com/' } }),
      ),
    );
    const response = await handler(authorized('/switchbot/devices'), env);
    expect(response.status).toBe(502);
    const error = await errorOf(response);
    expect(error['code']).toBe('vendor_error');
    expect(error['vendorStatus']).toBe(302);
  });

  it('maps HTTP 200 with statusCode other than 100 to vendor_error', async () => {
    const { handler } = makeHandler(
      vendorResponds(200, '{"statusCode":161,"body":{},"message":"device offline"}'),
    );
    const response = await handler(authorized('/switchbot/devices'), env);
    expect(response.status).toBe(502);
    const error = await errorOf(response);
    expect(error['code']).toBe('vendor_error');
    expect(error['vendorStatus']).toBe(200);
    expect(error['vendorStatusCode']).toBe(161);
    expect(error['vendorMessage']).toBe('device offline');
  });

  it.each([
    ['a body that is not JSON', '<html>oops</html>'],
    ['a body without a statusCode', '{"body":{}}'],
    ['a body that is not an object', '[1,2,3]'],
  ])('maps HTTP 200 with %s to vendor_error', async (_label, body) => {
    const { handler } = makeHandler(vendorResponds(200, body));
    const response = await handler(authorized('/switchbot/devices'), env);
    expect(response.status).toBe(502);
    expect((await errorOf(response))['code']).toBe('vendor_error');
  });

  it('does not pass a vendor error body through wholesale', async () => {
    const longMessage = 'x'.repeat(500);
    const { handler } = makeHandler(
      vendorResponds(
        500,
        JSON.stringify({
          statusCode: 190,
          message: longMessage,
          body: { internal: 'must-not-leak' },
          token: SWITCHBOT_TOKEN,
        }),
      ),
    );
    const response = await handler(authorized('/switchbot/devices'), env);
    const text = await response.clone().text();
    expect(text).not.toContain('must-not-leak');
    expect(text).not.toContain(SWITCHBOT_TOKEN);
    const error = await errorOf(response);
    expect(error['vendorMessage']).toBe('x'.repeat(200));
  });

  it('omits vendor detail it cannot extract safely', async () => {
    const { handler } = makeHandler(
      vendorResponds(502, '{"statusCode":"190","message":42}'),
    );
    const response = await handler(authorized('/switchbot/devices'), env);
    const error = await errorOf(response);
    expect(error['vendorStatus']).toBe(502);
    expect(error['vendorStatusCode']).toBeUndefined();
    expect(error['vendorMessage']).toBeUndefined();
  });

  it('maps a network failure to vendor_unreachable', async () => {
    const { handler } = makeHandler(() => Promise.reject(new TypeError('fetch failed')));
    const response = await handler(authorized('/switchbot/devices'), env);
    expect(response.status).toBe(502);
    expect((await errorOf(response))['code']).toBe('vendor_unreachable');
  });

  it.each(['TimeoutError', 'AbortError'])('maps %s to 504 vendor_timeout', async (name) => {
    const { handler } = makeHandler(() =>
      Promise.reject(new DOMException('The operation timed out.', name)),
    );
    const response = await handler(authorized('/switchbot/devices'), env);
    expect(response.status).toBe(504);
    expect((await errorOf(response))['code']).toBe('vendor_timeout');
  });
});

describe('internal failures', () => {
  it('answers a bare 500 and leaks neither the cause nor any secret', async () => {
    const handler = createHandler({
      fetch: okUpstream,
      now: () => NOW,
      nonce: () => {
        throw new Error(`boom ${SWITCHBOT_SECRET}`);
      },
      log: () => undefined,
    });
    const response = await handler(authorized('/switchbot/devices'), env);
    expect(response.status).toBe(500);
    expectSecurityHeaders(response);
    const text = await response.text();
    expect(text).toContain('"internal_error"');
    expect(text).not.toContain('boom');
    expect(text).not.toContain(SWITCHBOT_SECRET);
  });
});

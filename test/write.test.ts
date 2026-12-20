import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { Env } from '../src/config.js';
import { createHandler } from '../src/handler.js';

/**
 * End-to-end tests of the write path: role separation, the fail-closed
 * allow-list, typed command parsing, exact upstream construction, and
 * the no-retry failure model. The upstream fetch is a fake; no network
 * is touched and every secret and device id below is invented.
 */

const READ_TOKEN = 'read-token-0123456789abcdef-0123456789';
const WRITE_TOKEN = 'write-token-0123456789abcdef-01234567';
const SWITCHBOT_TOKEN = 'switchbot-token-for-tests';
const SWITCHBOT_SECRET = 'switchbot-secret-for-tests';
const NOW = 1_700_000_000_000;
const NONCE = '00000000-0000-4000-8000-000000000002';

const BULB = 'AAAAAAAAAAAA';
const LIMITED_BULB = 'CCCCCCCCCCCC';
const AIRCON = '02-000000000000-00000000';
const REMOTE = '02-000000000000-00000001';
const UNLISTED = 'BBBBBBBBBBBB';

const ALLOWLIST = JSON.stringify({
  devices: [
    {
      id: BULB,
      type: 'color-bulb',
      commands: ['turnOn', 'turnOff', 'setBrightness', 'setColor', 'setColorTemperature'],
    },
    { id: LIMITED_BULB, type: 'color-bulb', commands: ['turnOff'] },
    { id: AIRCON, type: 'infrared-air-conditioner', commands: ['setAll', 'turnOff'] },
    { id: REMOTE, type: 'infrared-customize', buttons: ['Power', 'Night'] },
  ],
});

const env: Env = {
  SWITCHBOT_TOKEN,
  SWITCHBOT_SECRET,
  NEPHELE_TOKEN: READ_TOKEN,
  NEPHELE_DISABLED: 'false',
  NEPHELE_WRITE_TOKEN: WRITE_TOKEN,
  NEPHELE_WRITE_ALLOWLIST: ALLOWLIST,
  NEPHELE_WRITE_DISABLED: 'false',
};

type Call = { url: string; init: RequestInit };
type Upstream = (url: string, init: RequestInit) => Promise<Response>;

const okUpstream: Upstream = () =>
  Promise.resolve(
    new Response('{"statusCode":100,"body":{"internal":"must-not-leak"},"message":"success"}', {
      status: 200,
    }),
  );

const makeHandler = (upstream: Upstream = okUpstream) => {
  const calls: Call[] = [];
  const logs: string[] = [];
  const handler = createHandler({
    fetch: (url, init) => {
      calls.push({ url, init });
      return upstream(url, init);
    },
    now: () => NOW,
    nonce: () => NONCE,
    log: (line) => {
      logs.push(line);
    },
  });
  return { calls, handler, logs };
};

const request = (path: string, init: RequestInit = {}): Request =>
  new Request(`https://bridge.example${path}`, init);

const command = (
  deviceId: string,
  body: string,
  token: string = WRITE_TOKEN,
  contentType = 'application/json',
): Request =>
  request(`/switchbot/devices/${deviceId}/commands`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': contentType },
    body,
  });

const json = (value: unknown): string => JSON.stringify(value);

const read = (path: string, token: string = READ_TOKEN): Request =>
  request(path, { headers: { authorization: `Bearer ${token}` } });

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

const upstreamBody = (calls: readonly Call[]): unknown => {
  const call = calls[0];
  if (call === undefined || typeof call.init.body !== 'string') {
    throw new Error('no upstream body');
  }
  const parsed: unknown = JSON.parse(call.init.body);
  return parsed;
};

describe('role separation', () => {
  it('refuses the read token on the write route', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(command(BULB, json({ command: 'turnOff' }), READ_TOKEN), env);
    expect(response.status).toBe(403);
    expect((await errorOf(response))['code']).toBe('insufficient_role');
    expect(calls).toHaveLength(0);
  });

  it.each(['/switchbot/devices', '/switchbot/scenes', `/switchbot/devices/${BULB}/status`])(
    'refuses the write token on the read route %s',
    async (path) => {
      const { calls, handler } = makeHandler();
      const response = await handler(read(path, WRITE_TOKEN), env);
      expect(response.status).toBe(403);
      expect((await errorOf(response))['code']).toBe('insufficient_role');
      expect(calls).toHaveLength(0);
    },
  );

  it('still answers 401 for a token that is neither', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(
      command(BULB, json({ command: 'turnOff' }), 'neither-token-0123456789abcdef-0123'),
      env,
    );
    expect(response.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('has no write surface when the write token is unset, and reads continue', async () => {
    const { calls, handler } = makeHandler();
    const readOnly: Env = { ...env, NEPHELE_WRITE_TOKEN: undefined };
    const response = await handler(command(BULB, json({ command: 'turnOff' }), READ_TOKEN), readOnly);
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('write_not_configured');
    expect((await handler(read('/switchbot/devices'), readOnly)).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('never opens writes for a short write token', async () => {
    const { calls, handler } = makeHandler();
    const short: Env = { ...env, NEPHELE_WRITE_TOKEN: 'too-short' };
    expect((await handler(command(BULB, json({ command: 'turnOff' }), 'too-short'), short)).status).toBe(401);
    const response = await handler(command(BULB, json({ command: 'turnOff' }), READ_TOKEN), short);
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('write_not_configured');
    expect(calls).toHaveLength(0);
  });

  it('never opens writes when both role tokens are the same value', async () => {
    const { calls, handler } = makeHandler();
    const duplicated: Env = { ...env, NEPHELE_WRITE_TOKEN: READ_TOKEN };
    const response = await handler(command(BULB, json({ command: 'turnOff' }), READ_TOKEN), duplicated);
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('write_not_configured');
    expect((await handler(read('/switchbot/devices'), duplicated)).status).toBe(200);
    expect(calls).toHaveLength(1);
  });
});

describe('write configuration fails closed, reads continue', () => {
  it.each([
    ['a missing allow-list', undefined],
    ['an empty allow-list secret', ''],
    ['allow-list that is not JSON', 'not json'],
    ['an array at the top', '[]'],
    ['an unknown top-level field', json({ devices: [], extra: true })],
    ['devices that is not an array', json({ devices: {} })],
    ['an unknown device type', json({ devices: [{ id: BULB, type: 'lock', commands: ['unlock'] }] })],
    ['a wildcard device id', json({ devices: [{ id: '*', type: 'color-bulb', commands: ['turnOff'] }] })],
    ['an unknown command', json({ devices: [{ id: BULB, type: 'color-bulb', commands: ['toggle'] }] })],
    ['a command the type does not have', json({ devices: [{ id: AIRCON, type: 'infrared-air-conditioner', commands: ['turnOn'] }] })],
    ['setAll on a bulb', json({ devices: [{ id: BULB, type: 'color-bulb', commands: ['setAll'] }] })],
    ['an empty command list', json({ devices: [{ id: BULB, type: 'color-bulb', commands: [] }] })],
    ['a duplicated command', json({ devices: [{ id: BULB, type: 'color-bulb', commands: ['turnOff', 'turnOff'] }] })],
    ['an unknown device field', json({ devices: [{ id: BULB, type: 'color-bulb', commands: ['turnOff'], name: 'x' }] })],
    ['buttons on a bulb', json({ devices: [{ id: BULB, type: 'color-bulb', buttons: ['Power'] }] })],
    ['commands on a customize remote', json({ devices: [{ id: REMOTE, type: 'infrared-customize', commands: ['turnOff'] }] })],
    ['an empty button list', json({ devices: [{ id: REMOTE, type: 'infrared-customize', buttons: [] }] })],
    ['a duplicated button', json({ devices: [{ id: REMOTE, type: 'infrared-customize', buttons: ['Power', 'Power'] }] })],
    ['an empty button name', json({ devices: [{ id: REMOTE, type: 'infrared-customize', buttons: [''] }] })],
    [
      'a duplicated device id',
      json({
        devices: [
          { id: BULB, type: 'color-bulb', commands: ['turnOff'] },
          { id: BULB, type: 'color-bulb', commands: ['turnOn'] },
        ],
      }),
    ],
  ])('disables writes only for %s', async (_label, allowlist) => {
    const { calls, handler } = makeHandler();
    const broken: Env = { ...env, NEPHELE_WRITE_ALLOWLIST: allowlist };
    const response = await handler(command(BULB, json({ command: 'turnOff' })), broken);
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('write_not_configured');
    expect(calls).toHaveLength(0);
    expect((await handler(read('/switchbot/devices'), broken)).status).toBe(200);
  });

  it('denies everything for an empty device list', async () => {
    const { calls, handler } = makeHandler();
    const empty: Env = { ...env, NEPHELE_WRITE_ALLOWLIST: json({ devices: [] }) };
    const response = await handler(command(BULB, json({ command: 'turnOff' })), empty);
    expect(response.status).toBe(403);
    expect((await errorOf(response))['code']).toBe('command_not_allowed');
    expect(calls).toHaveLength(0);
  });
});

describe('allow-list refusals', () => {
  it.each([
    ['an unlisted device', UNLISTED, { command: 'turnOff' }],
    ['a command not listed for the device', LIMITED_BULB, { command: 'turnOn' }],
    ['setAll sent to a bulb', BULB, { command: 'setAll', temperatureC: 24, mode: 'heat', fan: 'auto' }],
    ['turnOn sent to an air conditioner', AIRCON, { command: 'turnOn' }],
    ['brightness sent to an air conditioner', AIRCON, { command: 'setBrightness', brightness: 50 }],
    ['a button not listed', REMOTE, { command: 'customize', button: 'Turbo' }],
    ['customize sent to a bulb', BULB, { command: 'customize', button: 'Power' }],
    ['a standard command sent to a customize remote', REMOTE, { command: 'turnOff' }],
  ])('refuses %s with 403 and no vendor call', async (_label, deviceId, body) => {
    const { calls, handler } = makeHandler();
    const response = await handler(command(deviceId, json(body)), env);
    expect(response.status).toBe(403);
    expect((await errorOf(response))['code']).toBe('command_not_allowed');
    expect(calls).toHaveLength(0);
  });

  it('does not distinguish an absent device from a refused command', async () => {
    const { handler } = makeHandler();
    const absent = await handler(command(UNLISTED, json({ command: 'turnOff' })), env);
    const refused = await handler(command(LIMITED_BULB, json({ command: 'turnOn' })), env);
    expect(absent.status).toBe(refused.status);
    expect(await absent.text()).toBe(await refused.text());
  });
});

describe('kill switches and routing', () => {
  it('stops writes only when the write switch is exactly "true"', async () => {
    const { calls, handler } = makeHandler();
    const disabled: Env = { ...env, NEPHELE_WRITE_DISABLED: 'true' };
    const response = await handler(command(BULB, json({ command: 'turnOff' })), disabled);
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('write_disabled');
    expect(calls).toHaveLength(0);
    expect((await handler(read('/switchbot/devices'), disabled)).status).toBe(200);
  });

  it('is not disabled by any other write switch value', async () => {
    const { handler } = makeHandler();
    const response = await handler(command(BULB, json({ command: 'turnOff' })), {
      ...env,
      NEPHELE_WRITE_DISABLED: 'TRUE',
    });
    expect(response.status).toBe(200);
  });

  it('lets the global kill switch cover writes first', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(command(BULB, json({ command: 'turnOff' })), {
      ...env,
      NEPHELE_DISABLED: 'true',
    });
    expect(response.status).toBe(503);
    expect((await errorOf(response))['code']).toBe('bridge_disabled');
    expect(calls).toHaveLength(0);
  });

  it('answers 405 with Allow: POST for other methods on the command route', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(read(`/switchbot/devices/${BULB}/commands`, WRITE_TOKEN), env);
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
    expect(calls).toHaveLength(0);
  });

  it('answers 400 for a malformed device id on the command route', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(command('bad.id', json({ command: 'turnOff' })), env);
    expect(response.status).toBe(400);
    expect((await errorOf(response))['code']).toBe('invalid_device_id');
    expect(calls).toHaveLength(0);
  });
});

describe('request body discipline', () => {
  it('requires a JSON content type', async () => {
    const { calls, handler } = makeHandler();
    const plain = await handler(command(BULB, json({ command: 'turnOff' }), WRITE_TOKEN, 'text/plain'), env);
    expect(plain.status).toBe(415);
    expect((await errorOf(plain))['code']).toBe('unsupported_media_type');
    const bare = await handler(
      request(`/switchbot/devices/${BULB}/commands`, {
        method: 'POST',
        headers: { authorization: `Bearer ${WRITE_TOKEN}` },
      }),
      env,
    );
    expect(bare.status).toBe(415);
    expect(calls).toHaveLength(0);
  });

  it('accepts a charset parameter', async () => {
    const { handler } = makeHandler();
    const response = await handler(
      command(BULB, json({ command: 'turnOff' }), WRITE_TOKEN, 'application/json; charset=utf-8'),
      env,
    );
    expect(response.status).toBe(200);
  });

  it('refuses a body over 1 KiB before parsing it', async () => {
    const { calls, handler } = makeHandler();
    const response = await handler(command(BULB, `{"command":"turnOff","pad":"${'x'.repeat(1100)}"}`), env);
    expect(response.status).toBe(413);
    expect((await errorOf(response))['code']).toBe('body_too_large');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['not JSON', '{'],
    ['an array', '[]'],
    ['null', 'null'],
    ['a bare string', '"turnOff"'],
    ['no command', '{}'],
    ['toggle, which is not offered', json({ command: 'toggle' })],
    ['unlock, which is never offered', json({ command: 'unlock' })],
    ['an unknown field', json({ command: 'turnOff', parameter: 'default' })],
    ['a missing field', json({ command: 'setBrightness' })],
    ['a string brightness', json({ command: 'setBrightness', brightness: '50' })],
    ['a fractional brightness', json({ command: 'setBrightness', brightness: 50.5 })],
    ['brightness 0', json({ command: 'setBrightness', brightness: 0 })],
    ['brightness 101', json({ command: 'setBrightness', brightness: 101 })],
    ['a negative channel', json({ command: 'setColor', red: -1, green: 0, blue: 0 })],
    ['a channel over 255', json({ command: 'setColor', red: 0, green: 256, blue: 0 })],
    ['a missing channel', json({ command: 'setColor', red: 0, green: 0 })],
    ['kelvin below range', json({ command: 'setColorTemperature', kelvin: 2699 })],
    ['kelvin above range', json({ command: 'setColorTemperature', kelvin: 6501 })],
    ['a temperature below 16', json({ command: 'setAll', temperatureC: 15, mode: 'heat', fan: 'auto' })],
    ['a temperature above 30', json({ command: 'setAll', temperatureC: 31, mode: 'cool', fan: 'auto' })],
    ['a fractional temperature', json({ command: 'setAll', temperatureC: 24.5, mode: 'heat', fan: 'auto' })],
    ['a numeric vendor mode code', json({ command: 'setAll', temperatureC: 24, mode: 5, fan: 'auto' })],
    ['an unknown mode', json({ command: 'setAll', temperatureC: 24, mode: 'turbo', fan: 'auto' })],
    ['an unknown fan speed', json({ command: 'setAll', temperatureC: 24, mode: 'heat', fan: 'max' })],
    ['a caller-supplied power field', json({ command: 'setAll', temperatureC: 24, mode: 'heat', fan: 'auto', power: 'off' })],
    ['an empty button', json({ command: 'customize', button: '' })],
    ['an over-long button', json({ command: 'customize', button: 'x'.repeat(65) })],
    ['a button with a control character', json({ command: 'customize', button: 'a\u0000b' })],
  ])('refuses %s with 400 invalid_command and no vendor call', async (_label, body) => {
    const { calls, handler } = makeHandler();
    const response = await handler(command(BULB, body), env);
    expect(response.status).toBe(400);
    expect((await errorOf(response))['code']).toBe('invalid_command');
    expect(calls).toHaveLength(0);
  });
});

describe('upstream construction', () => {
  it('signs the command, fixes the host and path, and never forwards the query', async () => {
    const { calls, handler } = makeHandler();
    await handler(
      request(`/switchbot/devices/${BULB}/commands?admin=true`, {
        method: 'POST',
        headers: { authorization: `Bearer ${WRITE_TOKEN}`, 'content-type': 'application/json' },
        body: json({ command: 'turnOn' }),
      }),
      env,
    );
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (call === undefined) throw new Error('no upstream call');
    expect(call.url).toBe(`https://api.switch-bot.com/v1.1/devices/${BULB}/commands`);
    expect(call.init.method).toBe('POST');
    expect(call.init.redirect).toBe('manual');
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(call.init.headers);
    expect(headers.get('content-type')).toBe('application/json; charset=utf8');
    expect(headers.get('authorization')).toBe(SWITCHBOT_TOKEN);
    expect(headers.get('t')).toBe(String(NOW));
    expect(headers.get('nonce')).toBe(NONCE);
    const expected = createHmac('sha256', SWITCHBOT_SECRET)
      .update(`${SWITCHBOT_TOKEN}${String(NOW)}${NONCE}`)
      .digest('base64');
    expect(headers.get('sign')).toBe(expected);
    expect(upstreamBody(calls)).toEqual({ command: 'turnOn', parameter: 'default', commandType: 'command' });
  });

  it.each([
    [BULB, { command: 'turnOff' }, { command: 'turnOff', parameter: 'default', commandType: 'command' }],
    [BULB, { command: 'setBrightness', brightness: 1 }, { command: 'setBrightness', parameter: 1, commandType: 'command' }],
    [BULB, { command: 'setBrightness', brightness: 100 }, { command: 'setBrightness', parameter: 100, commandType: 'command' }],
    [BULB, { command: 'setColor', red: 255, green: 180, blue: 120 }, { command: 'setColor', parameter: '255:180:120', commandType: 'command' }],
    [BULB, { command: 'setColor', red: 0, green: 0, blue: 0 }, { command: 'setColor', parameter: '0:0:0', commandType: 'command' }],
    [BULB, { command: 'setColorTemperature', kelvin: 2700 }, { command: 'setColorTemperature', parameter: 2700, commandType: 'command' }],
    [BULB, { command: 'setColorTemperature', kelvin: 6500 }, { command: 'setColorTemperature', parameter: 6500, commandType: 'command' }],
    [AIRCON, { command: 'turnOff' }, { command: 'turnOff', parameter: 'default', commandType: 'command' }],
    [AIRCON, { command: 'setAll', temperatureC: 16, mode: 'auto', fan: 'auto' }, { command: 'setAll', parameter: '16,1,1,on', commandType: 'command' }],
    [AIRCON, { command: 'setAll', temperatureC: 24, mode: 'cool', fan: 'low' }, { command: 'setAll', parameter: '24,2,2,on', commandType: 'command' }],
    [AIRCON, { command: 'setAll', temperatureC: 25, mode: 'dry', fan: 'medium' }, { command: 'setAll', parameter: '25,3,3,on', commandType: 'command' }],
    [AIRCON, { command: 'setAll', temperatureC: 26, mode: 'fan', fan: 'high' }, { command: 'setAll', parameter: '26,4,4,on', commandType: 'command' }],
    [AIRCON, { command: 'setAll', temperatureC: 30, mode: 'heat', fan: 'auto' }, { command: 'setAll', parameter: '30,5,1,on', commandType: 'command' }],
    [REMOTE, { command: 'customize', button: 'Power' }, { command: 'Power', parameter: 'default', commandType: 'customize' }],
  ])('builds the vendor body for %s %j', async (deviceId, body, expected) => {
    const { calls, handler } = makeHandler();
    const response = await handler(command(deviceId, json(body)), env);
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(upstreamBody(calls)).toEqual(expected);
  });

  it('answers that the command was sent, not that it took effect', async () => {
    const { handler } = makeHandler();
    const response = await handler(command(AIRCON, json({ command: 'turnOff' })), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text = await response.text();
    expect(text).not.toContain('must-not-leak');
    const parsed: unknown = JSON.parse(text);
    expect(parsed).toEqual({ sent: true, deviceId: AIRCON, command: 'turnOff', vendorStatusCode: 100 });
  });
});

describe('vendor failures and the no-retry rule', () => {
  const vendorResponds = (status: number, body: string): Upstream =>
    () =>
      Promise.resolve(new Response(body, { status }));

  it.each([
    [200, '{"statusCode":190,"body":{},"message":"error"}', 'vendor_error', 190],
    [200, '{"statusCode":161,"body":{},"message":"device offline"}', 'vendor_error', 161],
    [200, '{"statusCode":151,"body":{},"message":"device type error"}', 'vendor_error', 151],
    [401, '{"statusCode":401,"message":"Unauthorized."}', 'vendor_auth_error', 401],
    [429, '{"statusCode":190,"message":"slow down"}', 'vendor_rate_limited', 190],
    [500, '{"statusCode":190,"message":"boom"}', 'vendor_server_error', 190],
  ])('maps vendor HTTP %i to 502 %s, once', async (status, body, code, statusCode) => {
    const { calls, handler } = makeHandler(vendorResponds(status, body));
    const response = await handler(command(BULB, json({ command: 'turnOff' })), env);
    expect(response.status).toBe(502);
    const error = await errorOf(response);
    expect(error['code']).toBe(code);
    expect(error['vendorStatusCode']).toBe(statusCode);
    expect(calls).toHaveLength(1);
  });

  it.each(['TimeoutError', 'AbortError'])(
    'reports %s as an unknown outcome and never resends',
    async (name) => {
      const { calls, handler } = makeHandler(() =>
        Promise.reject(new DOMException('The operation timed out.', name)),
      );
      const response = await handler(command(BULB, json({ command: 'turnOff' })), env);
      expect(response.status).toBe(504);
      expect((await errorOf(response))['code']).toBe('command_outcome_unknown');
      expect(calls).toHaveLength(1);
    },
  );

  it('reports a dropped connection as an unknown outcome too', async () => {
    const { calls, handler } = makeHandler(() => Promise.reject(new TypeError('fetch failed')));
    const response = await handler(command(REMOTE, json({ command: 'customize', button: 'Power' })), env);
    expect(response.status).toBe(504);
    expect((await errorOf(response))['code']).toBe('command_outcome_unknown');
    expect(calls).toHaveLength(1);
  });
});

describe('the write log line', () => {
  it('records device, command, and result, and nothing else', async () => {
    const { handler, logs } = makeHandler();
    await handler(command(BULB, json({ command: 'setBrightness', brightness: 37 })), env);
    expect(logs).toHaveLength(1);
    const line = logs[0] ?? '';
    const parsed: unknown = JSON.parse(line);
    expect(parsed).toEqual({
      event: 'nephele_write',
      deviceId: BULB,
      command: 'setBrightness',
      result: 'sent',
    });
    expect(line).not.toContain('37');
    expect(line).not.toContain(WRITE_TOKEN);
    expect(line).not.toContain(READ_TOKEN);
    expect(line).not.toContain(SWITCHBOT_TOKEN);
    expect(line).not.toContain(SWITCHBOT_SECRET);
  });

  it('records refusals and unknown outcomes', async () => {
    const refused = makeHandler();
    await refused.handler(command(UNLISTED, json({ command: 'turnOff' })), env);
    expect(refused.logs).toHaveLength(1);
    expect(refused.logs[0]).toContain('"result":"command_not_allowed"');

    const unknown = makeHandler(() => Promise.reject(new TypeError('fetch failed')));
    await unknown.handler(command(BULB, json({ command: 'turnOff' })), env);
    expect(unknown.logs).toHaveLength(1);
    expect(unknown.logs[0]).toContain('"result":"command_outcome_unknown"');
  });

  it('keeps reads silent', async () => {
    const { handler, logs } = makeHandler();
    await handler(read('/switchbot/devices'), env);
    expect(logs).toHaveLength(0);
  });
});

import { timingSafeEqual } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { parseBearerToken, tokensMatch } from '../src/auth.js';
import { bridgeState, parseConfig } from '../src/config.js';
import { parseRoute } from '../src/routes.js';

/**
 * Unit tests for the pure parsers: configuration, the Authorization
 * header, and the route allow-list.
 */

const BRIDGE_TOKEN = 'test-bridge-token-0123456789abcdef';

const fullEnv = {
  SWITCHBOT_TOKEN: 'fake-switchbot-token',
  SWITCHBOT_SECRET: 'fake-switchbot-secret',
  NEPHELE_TOKEN: BRIDGE_TOKEN,
};

describe('bridgeState', () => {
  it('is disabled only by the exact string "true"', () => {
    expect(bridgeState({ NEPHELE_DISABLED: 'true' })).toBe('disabled');
    expect(bridgeState({ NEPHELE_DISABLED: 'false' })).toBe('enabled');
    expect(bridgeState({ NEPHELE_DISABLED: 'TRUE' })).toBe('enabled');
    expect(bridgeState({ NEPHELE_DISABLED: '1' })).toBe('enabled');
    expect(bridgeState({ NEPHELE_DISABLED: '' })).toBe('enabled');
    expect(bridgeState({})).toBe('enabled');
  });
});

describe('parseConfig', () => {
  it('accepts a complete configuration', () => {
    const result = parseConfig(fullEnv);
    expect(result.ok).toBe(true);
  });

  it.each([
    ['SWITCHBOT_TOKEN', { ...fullEnv, SWITCHBOT_TOKEN: undefined }],
    ['SWITCHBOT_SECRET', { ...fullEnv, SWITCHBOT_SECRET: undefined }],
    ['NEPHELE_TOKEN', { ...fullEnv, NEPHELE_TOKEN: undefined }],
    ['an empty SWITCHBOT_TOKEN', { ...fullEnv, SWITCHBOT_TOKEN: '' }],
    ['an empty SWITCHBOT_SECRET', { ...fullEnv, SWITCHBOT_SECRET: '' }],
    ['an empty NEPHELE_TOKEN', { ...fullEnv, NEPHELE_TOKEN: '' }],
  ])('refuses a configuration missing %s', (_label, env) => {
    expect(parseConfig(env)).toEqual({ ok: false, error: { kind: 'not_configured' } });
  });

  it('requires a bridge token of at least 32 characters', () => {
    expect(parseConfig({ ...fullEnv, NEPHELE_TOKEN: 'a'.repeat(31) }).ok).toBe(false);
    expect(parseConfig({ ...fullEnv, NEPHELE_TOKEN: 'a'.repeat(32) }).ok).toBe(true);
  });
});

describe('parseBearerToken', () => {
  it('extracts the token', () => {
    expect(parseBearerToken(`Bearer ${BRIDGE_TOKEN}`)).toBe(BRIDGE_TOKEN);
    expect(parseBearerToken(`bearer ${BRIDGE_TOKEN}`)).toBe(BRIDGE_TOKEN);
    expect(parseBearerToken(`BEARER ${BRIDGE_TOKEN}`)).toBe(BRIDGE_TOKEN);
  });

  it.each([
    null,
    '',
    'Bearer',
    'Bearer ',
    'Bearer  double-space',
    'Bearer token with spaces',
    'Bearer\ttoken',
    `Basic ${BRIDGE_TOKEN}`,
    BRIDGE_TOKEN,
  ])('rejects %j', (header) => {
    expect(parseBearerToken(header)).toBeUndefined();
  });
});

describe('tokensMatch', () => {
  it('matches identical tokens', async () => {
    await expect(tokensMatch(BRIDGE_TOKEN, BRIDGE_TOKEN)).resolves.toBe(true);
  });

  it('rejects different tokens of the same length', async () => {
    await expect(tokensMatch('a'.repeat(64), 'b'.repeat(64))).resolves.toBe(false);
  });

  it('rejects a prefix and a longer token alike', async () => {
    await expect(tokensMatch(BRIDGE_TOKEN.slice(0, 10), BRIDGE_TOKEN)).resolves.toBe(false);
    await expect(tokensMatch(`${BRIDGE_TOKEN}x`, BRIDGE_TOKEN)).resolves.toBe(false);
  });

  it("uses the platform's timingSafeEqual when there is one, as on Workers", async () => {
    // Node has no crypto.subtle.timingSafeEqual, so the other tests
    // exercise the fallback. Lend it Node's own, briefly, to exercise
    // the branch production actually runs.
    Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
      configurable: true,
      value: (a: ArrayBuffer, b: ArrayBuffer) =>
        timingSafeEqual(new Uint8Array(a), new Uint8Array(b)),
    });
    try {
      await expect(tokensMatch(BRIDGE_TOKEN, BRIDGE_TOKEN)).resolves.toBe(true);
      await expect(tokensMatch('a'.repeat(64), BRIDGE_TOKEN)).resolves.toBe(false);
    } finally {
      Reflect.deleteProperty(crypto.subtle, 'timingSafeEqual');
    }
  });
});

describe('parseRoute', () => {
  it('accepts the three allow-listed reads', () => {
    expect(parseRoute('GET', '/switchbot/devices')).toEqual({
      ok: true,
      value: { kind: 'devices' },
    });
    expect(parseRoute('GET', '/switchbot/scenes')).toEqual({
      ok: true,
      value: { kind: 'scenes' },
    });
    expect(parseRoute('GET', '/switchbot/devices/A1B2C3D4E5F6/status')).toEqual({
      ok: true,
      value: { kind: 'deviceStatus', deviceId: 'A1B2C3D4E5F6' },
    });
  });

  it('accepts hyphens, underscores, and up to 64 characters in a device id', () => {
    expect(parseRoute('GET', '/switchbot/devices/a-b_c/status').ok).toBe(true);
    expect(parseRoute('GET', `/switchbot/devices/${'a'.repeat(64)}/status`).ok).toBe(true);
    expect(parseRoute('GET', '/switchbot/devices/x/status').ok).toBe(true);
  });

  it.each([
    '.',
    '..',
    '%2E%2E',
    'a.b',
    'a%2Fb',
    'a%5Cb',
    'a%20b',
    'a+b',
    'a%3Fb',
    '%E0%A4%A',
    'caf%C3%A9',
    'a'.repeat(65),
  ])('rejects the device id %j', (id) => {
    expect(parseRoute('GET', `/switchbot/devices/${id}/status`)).toEqual({
      ok: false,
      error: { kind: 'invalid_device_id' },
    });
  });

  it.each([
    '/',
    '/health',
    '/switchbot',
    '/switchbot/',
    '/switchbot/devices/',
    '/switchbot/devices//status',
    '/switchbot/devices/x',
    '/switchbot/devices/x/status/extra',
    '/switchbot/scenes/x/execute',
    '/SwitchBot/devices',
  ])('answers not_found for %s', (path) => {
    expect(parseRoute('GET', path)).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  it('answers method_not_allowed for a known path with another method', () => {
    expect(parseRoute('POST', '/switchbot/devices')).toEqual({
      ok: false,
      error: { kind: 'method_not_allowed', allow: 'GET' },
    });
    expect(parseRoute('POST', '/switchbot/scenes')).toEqual({
      ok: false,
      error: { kind: 'method_not_allowed', allow: 'GET' },
    });
    expect(parseRoute('POST', '/switchbot/devices/x/status')).toEqual({
      ok: false,
      error: { kind: 'method_not_allowed', allow: 'GET' },
    });
  });

  it('accepts only POST on the command route', () => {
    expect(parseRoute('POST', '/switchbot/devices/A1B2C3D4E5F6/commands')).toEqual({
      ok: true,
      value: { kind: 'commands', deviceId: 'A1B2C3D4E5F6' },
    });
    expect(parseRoute('GET', '/switchbot/devices/x/commands')).toEqual({
      ok: false,
      error: { kind: 'method_not_allowed', allow: 'POST' },
    });
  });

  it('answers not_found, not 405, for another method on an unknown path', () => {
    expect(parseRoute('POST', '/nope')).toEqual({ ok: false, error: { kind: 'not_found' } });
  });
});

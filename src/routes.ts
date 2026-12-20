import type { BridgeError } from './errors.js';
import type { Brand, Result } from './result.js';
import { err, ok } from './result.js';

/**
 * The route allow-list, and the whole of it: three reads and one
 * command route.
 *
 * There is no generic passthrough. A path is matched segment by
 * segment against the shapes below; everything else is `not_found`,
 * whatever its method, and a known shape with another method is
 * `method_not_allowed`, carrying the one method that shape allows.
 * Whether the command route is open at all — configured, enabled,
 * and asked by the write role — is the handler's question, not this
 * parser's. `/health` is not here: it is the one unauthenticated
 * route, and the handler answers it before authentication, so this
 * parser only ever sees authorized requests.
 */

export type DeviceId = Brand<string, 'DeviceId'>;

export type ReadRoute =
  | { readonly kind: 'devices' }
  | { readonly kind: 'scenes' }
  | { readonly kind: 'deviceStatus'; readonly deviceId: DeviceId };

export type Route = ReadRoute | { readonly kind: 'commands'; readonly deviceId: DeviceId };

/**
 * A device id this bridge is willing to put in an upstream path:
 * 1 to 64 ASCII letters, digits, hyphens, or underscores.
 *
 * Deliberately not "12 hex characters", although physical SwitchBot
 * devices use those today: virtual and infrared devices are not
 * documented to, and a bridge that refuses a real device is worse
 * than one that forwards a harmless shape. What the shape does rule
 * out, by construction, is every path trick: no dot, so no `.` or
 * `..`; no slash, backslash, or percent, encoded or otherwise,
 * because the segment is decoded first and checked after.
 */
// Checked by code unit on purpose: the accepted set is ASCII, so
// anything a wider reading would treat specially is rejected anyway.
const isDeviceIdCode = (code: number): boolean =>
  (code >= 0x61 && code <= 0x7a) || // a-z
  (code >= 0x41 && code <= 0x5a) || // A-Z
  (code >= 0x30 && code <= 0x39) || // 0-9
  code === 0x2d || // -
  code === 0x5f; // _

export const isDeviceId = (value: string): value is DeviceId =>
  value.length >= 1 &&
  value.length <= 64 &&
  Array.from({ length: value.length }, (_unused, index) => value.charCodeAt(index)).every(
    isDeviceIdCode,
  );

const parseDeviceId = (segment: string): Result<DeviceId, BridgeError> => {
  const decoded = ((): string | undefined => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return undefined;
    }
  })();
  return decoded !== undefined && isDeviceId(decoded)
    ? ok(decoded)
    : err({ kind: 'invalid_device_id' });
};

type Shape =
  | { readonly kind: 'devices' }
  | { readonly kind: 'scenes' }
  | { readonly kind: 'deviceStatus'; readonly segment: string }
  | { readonly kind: 'commands'; readonly segment: string };

const shapeOf = (pathname: string): Shape | undefined => {
  const segments = pathname.split('/');
  if (segments.length === 3 && segments[0] === '' && segments[1] === 'switchbot') {
    if (segments[2] === 'devices') return { kind: 'devices' };
    if (segments[2] === 'scenes') return { kind: 'scenes' };
    return undefined;
  }
  if (
    segments.length === 5 &&
    segments[0] === '' &&
    segments[1] === 'switchbot' &&
    segments[2] === 'devices' &&
    segments[3] !== undefined &&
    segments[3].length > 0
  ) {
    if (segments[4] === 'status') return { kind: 'deviceStatus', segment: segments[3] };
    if (segments[4] === 'commands') return { kind: 'commands', segment: segments[3] };
  }
  return undefined;
};

export const parseRoute = (method: string, pathname: string): Result<Route, BridgeError> => {
  const shape = shapeOf(pathname);
  if (shape === undefined) return err({ kind: 'not_found' });
  const allowed = shape.kind === 'commands' ? 'POST' : 'GET';
  if (method !== allowed) return err({ kind: 'method_not_allowed', allow: allowed });
  switch (shape.kind) {
    case 'devices':
      return ok({ kind: 'devices' });
    case 'scenes':
      return ok({ kind: 'scenes' });
    case 'deviceStatus': {
      const deviceId = parseDeviceId(shape.segment);
      return deviceId.ok
        ? ok({ kind: 'deviceStatus', deviceId: deviceId.value })
        : deviceId;
    }
    case 'commands': {
      const deviceId = parseDeviceId(shape.segment);
      return deviceId.ok ? ok({ kind: 'commands', deviceId: deviceId.value }) : deviceId;
    }
  }
};

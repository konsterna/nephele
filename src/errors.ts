/**
 * Every failure the bridge can answer with, as data.
 *
 * The `kind` is the wire code, so the type and the API cannot drift
 * apart. Vendor failures that reached SwitchBot carry a small, safely
 * extracted detail — never the vendor body wholesale, which is the
 * vendor's to change and not ours to republish. No variant can hold a
 * secret, so no error response can leak one.
 */

export type VendorDetail = {
  /** The HTTP status SwitchBot answered with. */
  readonly status: number;
  /** SwitchBot's own `statusCode`, when the body carried a number. */
  readonly statusCode: number | undefined;
  /** SwitchBot's own `message`, length-capped, when it carried a string. */
  readonly message: string | undefined;
};

export type BridgeError =
  | {
      readonly kind:
        | 'unauthorized'
        | 'invalid_device_id'
        | 'not_found'
        | 'method_not_allowed'
        | 'not_configured'
        | 'bridge_disabled'
        | 'vendor_unreachable'
        | 'vendor_timeout'
        | 'internal_error';
    }
  | {
      readonly kind:
        | 'vendor_auth_error'
        | 'vendor_rate_limited'
        | 'vendor_error'
        | 'vendor_server_error';
      readonly vendor: VendorDetail;
    };

const statusOf = (error: BridgeError): number => {
  switch (error.kind) {
    case 'invalid_device_id':
      return 400;
    case 'unauthorized':
      return 401;
    case 'not_found':
      return 404;
    case 'method_not_allowed':
      return 405;
    case 'internal_error':
      return 500;
    case 'vendor_auth_error':
    case 'vendor_rate_limited':
    case 'vendor_error':
    case 'vendor_server_error':
    case 'vendor_unreachable':
      return 502;
    case 'not_configured':
    case 'bridge_disabled':
      return 503;
    case 'vendor_timeout':
      return 504;
  }
};

const messageOf = (error: BridgeError): string => {
  switch (error.kind) {
    case 'unauthorized':
      return 'A valid bearer token is required.';
    case 'invalid_device_id':
      return 'The device id is not a shape this bridge forwards.';
    case 'not_found':
      return 'No such route.';
    case 'method_not_allowed':
      return 'This bridge is read-only; use GET.';
    case 'not_configured':
      return 'The bridge is missing a required secret, or its token is too short.';
    case 'bridge_disabled':
      return 'The bridge is disabled by its kill switch.';
    case 'vendor_auth_error':
      return 'SwitchBot rejected the bridge credentials.';
    case 'vendor_rate_limited':
      return 'SwitchBot is rate limiting the bridge.';
    case 'vendor_error':
      return 'SwitchBot answered with an error.';
    case 'vendor_server_error':
      return 'SwitchBot answered with a server error.';
    case 'vendor_unreachable':
      return 'SwitchBot could not be reached.';
    case 'vendor_timeout':
      return 'SwitchBot did not answer in time.';
    case 'internal_error':
      return 'The bridge failed internally.';
  }
};

/**
 * The headers on every response, success or failure: JSON, never
 * cached (the bodies describe someone's home), never sniffed into
 * another type. No CORS headers anywhere — this is not a browser API.
 */
const baseHeaders: Readonly<Record<string, string>> = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

export const jsonResponse = (status: number, body: string): Response =>
  new Response(body, { status, headers: { ...baseHeaders } });

export const errorResponse = (error: BridgeError): Response => {
  const vendor =
    'vendor' in error
      ? {
          vendorStatus: error.vendor.status,
          vendorStatusCode: error.vendor.statusCode,
          vendorMessage: error.vendor.message,
        }
      : {};
  const extra: Readonly<Record<string, string>> =
    error.kind === 'unauthorized'
      ? { 'www-authenticate': 'Bearer' }
      : error.kind === 'method_not_allowed'
        ? { allow: 'GET' }
        : {};
  return new Response(
    JSON.stringify({ error: { code: error.kind, message: messageOf(error), ...vendor } }),
    { status: statusOf(error), headers: { ...baseHeaders, ...extra } },
  );
};

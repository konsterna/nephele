import type { BridgeError } from './errors.js';
import type { Result } from './result.js';
import { err, ok } from './result.js';

/**
 * Bearer authentication for the one caller this bridge exists for.
 *
 * The comparison is constant-time in the way that matters: both
 * tokens are hashed first, so the values actually compared are always
 * 32 bytes, and neither the configured token's length nor a shared
 * prefix can be read out of the timing. A static bearer token is
 * replayable if it leaks; the answer to that is the narrowness of the
 * bridge (three reads, and allow-listed commands under a separate
 * token), the kill switches, and rotating the token — not a more
 * elaborate protocol the caller cannot speak.
 */

/**
 * `Bearer <token>`, parsed strictly: the scheme is case-insensitive
 * as HTTP requires, then exactly one space, then a token with no
 * whitespace in it. Anything else is not a bearer token.
 */
export const parseBearerToken = (header: string | null): string | undefined => {
  if (header === null) return undefined;
  const space = header.indexOf(' ');
  if (space === -1) return undefined;
  const scheme = header.slice(0, space).toLowerCase();
  const token = header.slice(space + 1);
  return scheme === 'bearer' &&
    token.length > 0 &&
    !token.includes(' ') &&
    !token.includes('\t')
    ? token
    : undefined;
};

const sha256 = (value: string): Promise<ArrayBuffer> =>
  crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));

/**
 * Workers provides `crypto.subtle.timingSafeEqual`; Node, where the
 * tests run, does not. The fallback is the same comparison written
 * out: every byte examined, differences accumulated, no early exit.
 * Both inputs are SHA-256 digests, so they are the same length.
 */
type MaybeTimingSafe = {
  readonly timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean;
};

const digestsMatch = (a: ArrayBuffer, b: ArrayBuffer): boolean => {
  const subtle: MaybeTimingSafe = crypto.subtle;
  if (subtle.timingSafeEqual !== undefined) return subtle.timingSafeEqual(a, b);
  const other = new Uint8Array(b);
  const difference = [...new Uint8Array(a)].reduce(
    (accumulated, byte, index) => accumulated | (byte ^ (other[index] ?? 0)),
    a.byteLength ^ b.byteLength,
  );
  return difference === 0;
};

export const tokensMatch = async (presented: string, expected: string): Promise<boolean> => {
  const [presentedDigest, expectedDigest] = await Promise.all([
    sha256(presented),
    sha256(expected),
  ]);
  return digestsMatch(presentedDigest, expectedDigest);
};

export type Role = 'read' | 'write';

/**
 * Which role a presented token carries, if either. Both tokens are
 * compared unconditionally — against an empty string when no write
 * token is configured, which no presented token can match — so the
 * timing does not say which comparison succeeded, or whether a write
 * token exists. The roles do not nest: the write token reads nothing,
 * because a superset token would mean every routine read is made with
 * a credential that can also operate the home.
 */
export const authenticate = async (
  header: string | null,
  readToken: string,
  writeToken: string | undefined,
): Promise<Result<Role, BridgeError>> => {
  const presented = parseBearerToken(header);
  if (presented === undefined) return err({ kind: 'unauthorized' });
  const [isRead, isWrite] = await Promise.all([
    tokensMatch(presented, readToken),
    tokensMatch(presented, writeToken ?? ''),
  ]);
  if (isRead) return ok('read');
  return isWrite ? ok('write') : err({ kind: 'unauthorized' });
};

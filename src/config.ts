import type { Allowlist } from './allowlist.js';
import { parseAllowlist } from './allowlist.js';
import type { BridgeError } from './errors.js';
import type { Result } from './result.js';
import { err, ok } from './result.js';

/**
 * Configuration, parsed at the boundary.
 *
 * Required secrets, optional write secrets, and two plain variables,
 * all named in `wrangler.jsonc` and `.dev.vars.example`; the values
 * live only in Cloudflare's secret store (or a local `.dev.vars`,
 * which is git-ignored). There is no variable for the upstream host:
 * a configurable host is a configuration accident waiting to send
 * signed requests somewhere else, so the host is a constant in
 * `switchbot.ts`.
 */

export type Env = {
  readonly SWITCHBOT_TOKEN?: string | undefined;
  readonly SWITCHBOT_SECRET?: string | undefined;
  readonly NEPHELE_TOKEN?: string | undefined;
  readonly NEPHELE_DISABLED?: string | undefined;
  readonly NEPHELE_WRITE_TOKEN?: string | undefined;
  readonly NEPHELE_WRITE_ALLOWLIST?: string | undefined;
  readonly NEPHELE_WRITE_DISABLED?: string | undefined;
};

/**
 * Write access, in the only states it can be in. `unconfigured`
 * covers every way of not having a usable write token — unset, too
 * short, or the same value as the read token — because none of them
 * may open a write surface, and telling them apart in a response
 * would only describe the deployment. `misconfigured` is a usable
 * token whose allow-list is missing or unusable: the token still
 * authenticates, so its holder is told writes are not configured
 * rather than that their credential is wrong. Either way reads are
 * untouched; a write mistake never takes the bridge down with it.
 */
export type WriteAccess =
  | { readonly kind: 'unconfigured' }
  | { readonly kind: 'misconfigured'; readonly token: string }
  | { readonly kind: 'configured'; readonly token: string; readonly allowlist: Allowlist };

export type Config = {
  readonly switchbotToken: string;
  readonly switchbotSecret: string;
  readonly bridgeToken: string;
  readonly write: WriteAccess;
};

/**
 * The shortest bridge token the bridge will run with. The token is the
 * only thing between the internet and a home's sensor readings, and
 * nothing here rate-limits unauthenticated guesses, so it has to be a
 * generated secret (`openssl rand -hex 32` is 64 characters), not a
 * password someone typed. A shorter one is a misconfiguration, and is
 * answered as one instead of being quietly accepted. The write token
 * is held to the same floor.
 */
const MINIMUM_BRIDGE_TOKEN_LENGTH = 32;

export type BridgeState = 'enabled' | 'disabled';

/**
 * The kill switch. Only the exact string `"true"` disables, so a
 * typo'd value cannot take the bridge down — and, read the other way,
 * disabling it takes the one documented value, stated exactly.
 */
export const bridgeState = (env: Env): BridgeState =>
  env.NEPHELE_DISABLED === 'true' ? 'disabled' : 'enabled';

/**
 * The write-only kill switch, flipped the same way as the global one.
 * Stopping commands while keeping readings is a real operation — a
 * confused agent, a house guest, a device misbehaving — and it should
 * not cost the telemetry that says what is going on.
 */
export const writeState = (env: Env): BridgeState =>
  env.NEPHELE_WRITE_DISABLED === 'true' ? 'disabled' : 'enabled';

const present = (value: string | undefined): value is string =>
  value !== undefined && value.length > 0;

const parseWriteAccess = (env: Env, readToken: string): WriteAccess => {
  const token = env.NEPHELE_WRITE_TOKEN;
  if (
    !present(token) ||
    token.length < MINIMUM_BRIDGE_TOKEN_LENGTH ||
    token === readToken
  ) {
    return { kind: 'unconfigured' };
  }
  const allowlist = present(env.NEPHELE_WRITE_ALLOWLIST)
    ? parseAllowlist(env.NEPHELE_WRITE_ALLOWLIST)
    : undefined;
  return allowlist === undefined
    ? { kind: 'misconfigured', token }
    : { kind: 'configured', token, allowlist };
};

/** The write token authentication should recognize, if there is one. */
export const writeTokenOf = (write: WriteAccess): string | undefined => {
  switch (write.kind) {
    case 'unconfigured':
      return undefined;
    case 'misconfigured':
    case 'configured':
      return write.token;
  }
};

export const parseConfig = (env: Env): Result<Config, BridgeError> =>
  present(env.SWITCHBOT_TOKEN) &&
  present(env.SWITCHBOT_SECRET) &&
  present(env.NEPHELE_TOKEN) &&
  env.NEPHELE_TOKEN.length >= MINIMUM_BRIDGE_TOKEN_LENGTH
    ? ok({
        switchbotToken: env.SWITCHBOT_TOKEN,
        switchbotSecret: env.SWITCHBOT_SECRET,
        bridgeToken: env.NEPHELE_TOKEN,
        write: parseWriteAccess(env, env.NEPHELE_TOKEN),
      })
    : err({ kind: 'not_configured' });

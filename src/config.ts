import type { BridgeError } from './errors.js';
import type { Result } from './result.js';
import { err, ok } from './result.js';

/**
 * Configuration, parsed at the boundary.
 *
 * Three secrets and one plain variable, all named in `wrangler.jsonc`
 * and `.dev.vars.example`; the values live only in Cloudflare's secret
 * store (or a local `.dev.vars`, which is git-ignored). There is no
 * variable for the upstream host: a configurable host is a
 * configuration accident waiting to send signed requests somewhere
 * else, so the host is a constant in `switchbot.ts`.
 */

export type Env = {
  readonly SWITCHBOT_TOKEN?: string | undefined;
  readonly SWITCHBOT_SECRET?: string | undefined;
  readonly NEPHELE_TOKEN?: string | undefined;
  readonly NEPHELE_DISABLED?: string | undefined;
};

export type Config = {
  readonly switchbotToken: string;
  readonly switchbotSecret: string;
  readonly bridgeToken: string;
};

/**
 * The shortest bridge token the bridge will run with. The token is the
 * only thing between the internet and a home's sensor readings, and
 * nothing here rate-limits unauthenticated guesses, so it has to be a
 * generated secret (`openssl rand -hex 32` is 64 characters), not a
 * password someone typed. A shorter one is a misconfiguration, and is
 * answered as one instead of being quietly accepted.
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

const present = (value: string | undefined): value is string =>
  value !== undefined && value.length > 0;

export const parseConfig = (env: Env): Result<Config, BridgeError> =>
  present(env.SWITCHBOT_TOKEN) &&
  present(env.SWITCHBOT_SECRET) &&
  present(env.NEPHELE_TOKEN) &&
  env.NEPHELE_TOKEN.length >= MINIMUM_BRIDGE_TOKEN_LENGTH
    ? ok({
        switchbotToken: env.SWITCHBOT_TOKEN,
        switchbotSecret: env.SWITCHBOT_SECRET,
        bridgeToken: env.NEPHELE_TOKEN,
      })
    : err({ kind: 'not_configured' });

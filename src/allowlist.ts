import type { AirConditionerCommandKind, BulbCommandKind, Command } from './commands.js';
import { AIR_CONDITIONER_COMMANDS, BULB_COMMANDS, isButtonName } from './commands.js';
import { hasExactKeys, isRecord, nameList, parseJson } from './json.js';
import type { DeviceId } from './routes.js';
import { isDeviceId } from './routes.js';

/**
 * The write allow-list: which (device, command) pairs exist at all.
 *
 * The operator declares each device's type and, for a learned remote,
 * each button by name. There are no wildcards, for devices or for
 * commands, and an empty list denies everything (ADR 0003, constraint
 * 2). The bridge does not ask SwitchBot what a device is before
 * commanding it: that would spend a call, open a gap between the
 * answer and the command, and still trust a type string. A
 * declaration that does not match the hardware is answered by the
 * vendor's own type error, which is the honest signal.
 *
 * The list lives in a Worker secret rather than in this repository,
 * because device ids are account-specific and the repository is
 * public. That is a real compromise against configuration as code,
 * taken knowingly and recorded in ADR 0005.
 *
 * Parsing is all-or-nothing. An unknown type, an unknown field, a
 * command the declared type does not have, a duplicated id — any of
 * these makes the whole list unusable rather than partly effective,
 * because a partly effective allow-list is one nobody reviewed.
 */

export type AllowedDevice =
  | {
      readonly type: 'color-bulb';
      readonly id: DeviceId;
      readonly commands: readonly BulbCommandKind[];
    }
  | {
      readonly type: 'infrared-air-conditioner';
      readonly id: DeviceId;
      readonly commands: readonly AirConditionerCommandKind[];
    }
  | {
      readonly type: 'infrared-customize';
      readonly id: DeviceId;
      readonly buttons: readonly string[];
    };

export type Allowlist = readonly AllowedDevice[];

const buttonList = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(isButtonName) &&
  new Set(value).size === value.length
    ? value
    : undefined;

const parseDevice = (value: unknown): AllowedDevice | undefined => {
  if (!isRecord(value)) return undefined;
  const id = value['id'];
  if (typeof id !== 'string' || !isDeviceId(id)) return undefined;
  switch (value['type']) {
    case 'color-bulb': {
      const commands = nameList(value['commands'], BULB_COMMANDS);
      return hasExactKeys(value, ['id', 'type', 'commands']) && commands !== undefined
        ? { type: 'color-bulb', id, commands }
        : undefined;
    }
    case 'infrared-air-conditioner': {
      const commands = nameList(value['commands'], AIR_CONDITIONER_COMMANDS);
      return hasExactKeys(value, ['id', 'type', 'commands']) && commands !== undefined
        ? { type: 'infrared-air-conditioner', id, commands }
        : undefined;
    }
    case 'infrared-customize': {
      const buttons = buttonList(value['buttons']);
      return hasExactKeys(value, ['id', 'type', 'buttons']) && buttons !== undefined
        ? { type: 'infrared-customize', id, buttons }
        : undefined;
    }
    default:
      return undefined;
  }
};

/** The whole list, or nothing. An empty device list is a valid list. */
export const parseAllowlist = (text: string): Allowlist | undefined => {
  const body = parseJson(text);
  if (!isRecord(body) || !hasExactKeys(body, ['devices']) || !Array.isArray(body['devices'])) {
    return undefined;
  }
  const devices = body['devices'].map(parseDevice);
  const parsed = devices.filter((device) => device !== undefined);
  return parsed.length === devices.length &&
    new Set(parsed.map((device) => device.id)).size === parsed.length
    ? parsed
    : undefined;
};

/**
 * Whether this exact command may go to this exact device. A device
 * that is not listed and a command that is not listed for it are the
 * same answer, so the response cannot be used to inventory a home.
 */
export const isAllowed = (allowlist: Allowlist, deviceId: DeviceId, command: Command): boolean => {
  const device = allowlist.find((entry) => entry.id === deviceId);
  if (device === undefined) return false;
  switch (device.type) {
    case 'color-bulb':
      return device.commands.some((kind) => kind === command.kind);
    case 'infrared-air-conditioner':
      return device.commands.some((kind) => kind === command.kind);
    case 'infrared-customize':
      return command.kind === 'customize' && device.buttons.includes(command.button);
  }
};

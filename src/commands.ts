import type { BridgeError } from './errors.js';
import { hasExactKeys, integerIn, isRecord } from './json.js';
import type { Result } from './result.js';
import { err, ok } from './result.js';

/**
 * Every command this bridge can send, as a closed union, and the only
 * two conversions it permits: caller JSON into the union, strictly,
 * and the union into a vendor body the bridge constructs itself.
 * Caller JSON is never forwarded, so there is no field a caller can
 * add that reaches SwitchBot (ADR 0003, constraint 3).
 *
 * The scope is deliberately the device classes the maintainer can
 * verify against live hardware: a color bulb with absolute commands
 * only, an infrared air conditioner, and named buttons on a learned
 * infrared remote. There is no `toggle` — its effect depends on state
 * nobody may know, and a timed-out toggle is ambiguous in a way an
 * absolute command is not. There are no scenes (an indirect path to
 * whatever the app put in them), no plugs, bots, or curtains yet, and
 * no locks or garage doors, which ADR 0005 keeps as a permanent no.
 *
 * Two vendor details are undocumented and marked where they live: the
 * parameter type for brightness and color temperature, and the
 * learned-button body for remotes the vendor does not document at
 * all. Both are implemented in the form the official examples most
 * nearly state, and both are to be confirmed against live hardware
 * before this is called verified.
 */

export type AirConditionerMode = 'auto' | 'cool' | 'dry' | 'fan' | 'heat';
export type FanSpeed = 'auto' | 'low' | 'medium' | 'high';

export type Command =
  | { readonly kind: 'turnOn' }
  | { readonly kind: 'turnOff' }
  | { readonly kind: 'setBrightness'; readonly brightness: number }
  | {
      readonly kind: 'setColor';
      readonly red: number;
      readonly green: number;
      readonly blue: number;
    }
  | { readonly kind: 'setColorTemperature'; readonly kelvin: number }
  | {
      readonly kind: 'setAll';
      readonly temperatureC: number;
      readonly mode: AirConditionerMode;
      readonly fan: FanSpeed;
    }
  | { readonly kind: 'customize'; readonly button: string };

export type BulbCommandKind = 'turnOn' | 'turnOff' | 'setBrightness' | 'setColor' | 'setColorTemperature';
export type AirConditionerCommandKind = 'setAll' | 'turnOff';

export const BULB_COMMANDS: readonly BulbCommandKind[] = [
  'turnOn',
  'turnOff',
  'setBrightness',
  'setColor',
  'setColorTemperature',
];

export const AIR_CONDITIONER_COMMANDS: readonly AirConditionerCommandKind[] = ['setAll', 'turnOff'];

const MODES: readonly AirConditionerMode[] = ['auto', 'cool', 'dry', 'fan', 'heat'];
const FAN_SPEEDS: readonly FanSpeed[] = ['auto', 'low', 'medium', 'high'];

/**
 * A learned button's name, as it stands in the vendor's app: 1 to 64
 * characters, no control characters. Anything else about it is the
 * operator's declaration in the allow-list, matched exactly; the
 * name is data, never a path or a command this code interprets.
 */
export const isButtonName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= 1 &&
  value.length <= 64 &&
  Array.from({ length: value.length }, (_unused, index) => value.charCodeAt(index)).every(
    (code) => code >= 0x20 && code !== 0x7f,
  );

const invalid: Result<Command, BridgeError> = err({ kind: 'invalid_command' });

/**
 * Caller JSON into a command. Ranges are the vendor's documented
 * ones where it documents them (brightness 1-100, channels 0-255,
 * color temperature 2700-6500 K). The air-conditioner interval is
 * ours: the vendor documents no range or step at all, so the bridge
 * accepts whole degrees from 16 to 30 C, inside what ordinary units
 * offer, rather than forwarding whatever a caller typed. Modes and
 * fan speeds are names; the vendor's numeric codes never cross this
 * boundary in either direction. `setAll` carries no power field —
 * the bridge always sends it on, and switching off is `turnOff`, so
 * a caller cannot express a half-state.
 */
export const parseCommand = (body: unknown): Result<Command, BridgeError> => {
  if (!isRecord(body)) return invalid;
  switch (body['command']) {
    case 'turnOn':
      return hasExactKeys(body, ['command']) ? ok({ kind: 'turnOn' }) : invalid;
    case 'turnOff':
      return hasExactKeys(body, ['command']) ? ok({ kind: 'turnOff' }) : invalid;
    case 'setBrightness': {
      const brightness = integerIn(body['brightness'], 1, 100);
      return hasExactKeys(body, ['command', 'brightness']) && brightness !== undefined
        ? ok({ kind: 'setBrightness', brightness })
        : invalid;
    }
    case 'setColor': {
      const red = integerIn(body['red'], 0, 255);
      const green = integerIn(body['green'], 0, 255);
      const blue = integerIn(body['blue'], 0, 255);
      return hasExactKeys(body, ['command', 'red', 'green', 'blue']) &&
        red !== undefined &&
        green !== undefined &&
        blue !== undefined
        ? ok({ kind: 'setColor', red, green, blue })
        : invalid;
    }
    case 'setColorTemperature': {
      const kelvin = integerIn(body['kelvin'], 2700, 6500);
      return hasExactKeys(body, ['command', 'kelvin']) && kelvin !== undefined
        ? ok({ kind: 'setColorTemperature', kelvin })
        : invalid;
    }
    case 'setAll': {
      const temperatureC = integerIn(body['temperatureC'], 16, 30);
      const mode = MODES.find((name) => name === body['mode']);
      const fan = FAN_SPEEDS.find((name) => name === body['fan']);
      return hasExactKeys(body, ['command', 'temperatureC', 'mode', 'fan']) &&
        temperatureC !== undefined &&
        mode !== undefined &&
        fan !== undefined
        ? ok({ kind: 'setAll', temperatureC, mode, fan })
        : invalid;
    }
    case 'customize': {
      const button = body['button'];
      return hasExactKeys(body, ['command', 'button']) && isButtonName(button)
        ? ok({ kind: 'customize', button })
        : invalid;
    }
    default:
      return invalid;
  }
};

export type VendorCommandBody = {
  readonly command: string;
  readonly parameter: string | number;
  readonly commandType: 'command' | 'customize';
};

/** The vendor's mode codes: auto is documented as 0 or 1; 1 is sent. */
const modeCode = (mode: AirConditionerMode): number => {
  switch (mode) {
    case 'auto':
      return 1;
    case 'cool':
      return 2;
    case 'dry':
      return 3;
    case 'fan':
      return 4;
    case 'heat':
      return 5;
  }
};

const fanCode = (fan: FanSpeed): number => {
  switch (fan) {
    case 'auto':
      return 1;
    case 'low':
      return 2;
    case 'medium':
      return 3;
    case 'high':
      return 4;
  }
};

/**
 * The vendor body, constructed here and nowhere else.
 *
 * To be live-verified: the vendor gives no example for
 * `setBrightness` or `setColorTemperature`, so whether `parameter`
 * is a JSON number or a string is undocumented. A number is sent; if
 * live hardware answers `statusCode` 190, this is the first suspect,
 * and the fix is recorded here rather than rediscovered.
 *
 * To be live-verified likewise: learned remotes are documented only
 * in the general form — `commandType` `"customize"`, `command` the
 * button's name in the app — and some remote types (a learned light,
 * for one) are not documented at all. `"default"` is sent as the
 * parameter, as in every parameterless official example.
 */
export const vendorCommandBody = (command: Command): VendorCommandBody => {
  switch (command.kind) {
    case 'turnOn':
    case 'turnOff':
      return { command: command.kind, parameter: 'default', commandType: 'command' };
    case 'setBrightness':
      return { command: 'setBrightness', parameter: command.brightness, commandType: 'command' };
    case 'setColor':
      return {
        command: 'setColor',
        parameter: `${String(command.red)}:${String(command.green)}:${String(command.blue)}`,
        commandType: 'command',
      };
    case 'setColorTemperature':
      return {
        command: 'setColorTemperature',
        parameter: command.kelvin,
        commandType: 'command',
      };
    case 'setAll':
      return {
        command: 'setAll',
        parameter: `${String(command.temperatureC)},${String(modeCode(command.mode))},${String(fanCode(command.fan))},on`,
        commandType: 'command',
      };
    case 'customize':
      return { command: command.button, parameter: 'default', commandType: 'customize' };
  }
};

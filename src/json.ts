/**
 * The small strict-JSON vocabulary the parsers share. Everything here
 * treats input as hostile until it has been shown to be exactly the
 * shape expected: unknown fields are a failure, not a detail, because
 * a field nobody checked is a field somebody can smuggle.
 */

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseJson = (text: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
};

/** The record has exactly these keys: no missing, no extra. */
export const hasExactKeys = (record: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(record).length === keys.length && keys.every((key) => key in record);

/** An integer inside an inclusive interval, or nothing. */
export const integerIn = (value: unknown, low: number, high: number): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high
    ? value
    : undefined;

/**
 * A non-empty list drawn without repetition from a closed set of
 * names, or nothing. The closed set is the point: a name the code
 * does not know cannot be listed into existence.
 */
export const nameList = <T extends string>(
  value: unknown,
  allowed: readonly T[],
): readonly T[] | undefined => {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const names = value
    .map((entry) => allowed.find((name) => name === entry))
    .filter((name) => name !== undefined);
  return names.length === value.length && new Set(names).size === names.length
    ? names
    : undefined;
};

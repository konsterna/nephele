/**
 * The small functional vocabulary the rest of the code is written in:
 * expected failures are data, returned in a `Result`, never thrown.
 */

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const ok = <T, E>(value: T): Result<T, E> => ({ ok: true, value });

export const err = <T, E>(error: E): Result<T, E> => ({ ok: false, error });

declare const brand: unique symbol;

/**
 * A refined primitive: the only way to obtain one is the parser that
 * checked it, so functions downstream never re-validate.
 */
export type Brand<T, B extends string> = T & { readonly [brand]: B };

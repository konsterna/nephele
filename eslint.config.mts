import eslint from '@eslint/js';
import { defineConfig } from 'eslint/config';
import functional from 'eslint-plugin-functional';
import tseslint from 'typescript-eslint';

/**
 * Lint configuration: strict, type-checked, functional.
 *
 * Deviation, recorded deliberately: `functional/no-throw-statements` is
 * not enabled, because tests throw when a response is not even the
 * shape they are asserting about. In `src/` expected errors are data,
 * returned in `Result`; review, not this rule, keeps that line.
 *
 * This file is TypeScript, and it is linted and typechecked like the
 * rest of the repository. ESLint loads a TypeScript config through
 * `jiti` by default, which would be a dependency bought to read one
 * file; Node strips types itself, so the `lint` script states ESLint's
 * `unstable_native_nodejs_ts_config` flag instead. The caveat is real:
 * a bare `eslint` run, and an editor extension that starts ESLint
 * without the flag, will ask for `jiti` and lint nothing. Run
 * `pnpm lint`, or state the flag in the editor's ESLint arguments.
 */
export default defineConfig(
  {
    ignores: ['**/node_modules/**', 'coverage/**', '.wrangler/**'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    files: ['**/*.ts', '**/*.mts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { functional },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': true, 'ts-expect-error': true, 'ts-nocheck': true, 'ts-check': false },
      ],
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { allowDefaultCaseForExhaustiveSwitch: false, requireDefaultForNonUnion: true },
      ],
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      '@typescript-eslint/strict-boolean-expressions': [
        'error',
        {
          allowString: false,
          allowNumber: false,
          allowNullableObject: false,
          allowNullableBoolean: false,
          allowNullableString: false,
          allowNullableNumber: false,
          allowAny: false,
        },
      ],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-param-reassign': 'error',
      'functional/no-let': 'error',
      'functional/immutable-data': ['error', { ignoreImmediateMutation: true }],
      'functional/prefer-readonly-type': [
        'error',
        { allowLocalMutation: false, ignoreClass: false },
      ],
      'functional/no-loop-statements': 'error',
      'functional/no-classes': 'error',
      'functional/no-this-expressions': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      'no-console': 'error',
    },
  },
  {
    // The entry point wires the handler's one structured write log
    // line to the platform log. Everywhere else, no console at all.
    files: ['src/index.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['**/*.test.ts'],
    // Tests wire mutable in-memory sinks into ports; production code stays immutable.
    rules: { 'functional/immutable-data': 'off', 'functional/prefer-readonly-type': 'off' },
  },
);

import tseslint from 'typescript-eslint';

export const typedRules = tseslint.config(
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: './tsconfig.typecheck.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    rules: {
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/await-thenable': 'error',
    },
  },
);

export default [
  ...typedRules,
  {
    ignores: [
      'dist/',
      'coverage/',
      'test/e2e/generated/',
      'test/e2e/generated-v6-native/',
      'test/compat/fixture/',
      'test/ecosystem/',
      'test/package-consumer/fixture/',
      'node_modules/',
    ],
  },
];

import { lintRules } from '../../eslint.config.mjs';
import { typedRules } from '../../eslint.typed.config.mjs';

// Apply the same source and typed rules, with a project limited to these tests.
export default [
  ...lintRules,
  ...typedRules,
  {
    files: ['test/ecosystem/*.spec.ts'],
    languageOptions: {
      parserOptions: { project: './test/ecosystem/tsconfig.json' },
    },
  },
];

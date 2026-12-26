import type { Config } from 'jest';

const config: Config = {
  rootDir: '../..',
  testRegex: 'test/ecosystem/[^/]+\\.spec\\.ts$',
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      { tsconfig: 'test/ecosystem/tsconfig.json', diagnostics: { ignoreCodes: [151002] } },
    ],
  },
  testEnvironment: 'node',
};

export default config;

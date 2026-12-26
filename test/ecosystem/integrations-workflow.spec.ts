import fs from 'fs';
import {
  expectRequiredJob,
  readJobBlock,
  readJobIds,
  readNeeds,
  readRunCommands,
  readSteps,
  readTimeout,
  readTopLevelBlock,
} from '../__helpers__/workflows';

const workflow = fs.readFileSync('.github/workflows/integrations.yml', 'utf8');
const jobs = {
  'integration-checks': 'test:integrations',
  'ecosystem-e2e': 'test:e2e:ecosystem:published-only',
  'ecosystem-modern-e2e': 'test:e2e:ecosystem:modern:published-only',
  'audit-lifecycle': 'test:e2e:audit-lifecycle',
};

describe('optional integrations workflow', () => {
  it('only runs manually or weekly with a read-only token', () => {
    expect(readTopLevelBlock(workflow, 'on').trim()).toBe(
      "on:\n  workflow_dispatch:\n  schedule:\n    - cron: '17 4 * * 1'",
    );
    expect(readTopLevelBlock(workflow, 'permissions').trim()).toBe('permissions:\n  contents: read');
    expect(workflow).not.toMatch(/^ +(?:permissions|secrets):|\bsecrets\.|npm publish/m);
    expect(readJobIds(workflow)).toEqual(Object.keys(jobs));
  });

  it.each(Object.entries(jobs))('reports %s independently without masking errors', (id, script) => {
    const job = readJobBlock(workflow, id);
    expectRequiredJob(job);
    expect(readNeeds(job)).toEqual([]);
    expect(readTimeout(job)).toBe(id === 'integration-checks' ? 10 : 20);
    expect(readRunCommands(job)).toEqual(['npm ci', 'npm run ' + script]);
    const steps = readSteps(job);
    expect(steps.flatMap(({ uses }) => uses ?? [])).toEqual([
      'actions/checkout@v6',
      'actions/setup-node@v6',
    ]);
    expect(steps[0].block).toContain('persist-credentials: false');
    for (const step of steps) {
      expect(step.if).toBeNull();
      expect(step.continueOnError).toBeNull();
    }
  });

  it('keeps pinned published baselines separate from the packed audit candidate', () => {
    const { scripts } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    expect(scripts['test:e2e:ecosystem']).toBe('npm run test:e2e:ecosystem:published-only');
    expect(scripts['test:e2e:ecosystem:published-only']).toBe(
      'node scripts/test-ecosystem-e2e.js --mode published-only',
    );
    expect(scripts['test:e2e:ecosystem:modern:published-only']).toBe(
      'node scripts/test-modern-ecosystem-e2e.js',
    );
    expect(scripts['test:e2e:audit-lifecycle']).toBe(
      'npm run build && node test/ecosystem/audit-lifecycle/run.mjs',
    );
    const image = 'postgres:16.15-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685';
    for (const [id, fixture] of [
      ['ecosystem-e2e', 'fixture'],
      ['ecosystem-modern-e2e', 'modern-fixture'],
    ]) {
      const job = readJobBlock(workflow, id);
      const manifest = JSON.parse(fs.readFileSync('test/ecosystem/' + fixture + '/package.json', 'utf8'));
      expect(job).toContain('Published Tenancy ' + manifest.dependencies['@nestarc/tenancy']);
      expect(job).toContain('image: ' + image);
    }
  });
});

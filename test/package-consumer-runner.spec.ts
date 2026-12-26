import fs from 'node:fs';
import os from 'node:os';
import path from 'path';

const {
  INSTALL_ARGS,
  PACKAGE_CONSUMER_PROFILES,
  assertStandaloneBuild,
  assertStandaloneDependencies,
  createConsumerManifest,
} = require('../scripts/test-package-consumer');

describe('packed package consumer runner', () => {
  it('uses strict installation without peer-dependency bypass flags', () => {
    expect(INSTALL_ARGS).toEqual([
      'install',
      '--strict-peer-deps',
      '--omit=optional',
      '--no-audit',
      '--no-fund',
    ]);
    expect(INSTALL_ARGS).not.toContain('--force');
    expect(INSTALL_ARGS).not.toContain('--legacy-peer-deps');
  });

  it('defines full public-shape and root-without-cache profiles', () => {
    expect(
      PACKAGE_CONSUMER_PROFILES.map((profile: { id: string }) => profile.id),
    ).toEqual(['public-shape', 'root-without-cache']);

    const publicShape = PACKAGE_CONSUMER_PROFILES[0];
    const rootWithoutCache = PACKAGE_CONSUMER_PROFILES[1];

    expect(publicShape).toMatchObject({
      fixture: 'public-shape.ts',
      verifyOptionalPeersAbsent: false,
    });
    expect(publicShape.dependencies).toMatchObject({
      '@nestjs/cache-manager': '3.1.3',
      '@opentelemetry/api': '1.9.1',
      'cache-manager': '7.2.8',
    });
    expect(rootWithoutCache).toMatchObject({
      fixture: 'root-without-cache.ts',
      verifyOptionalPeersAbsent: true,
    });
    expect(rootWithoutCache.dependencies).not.toHaveProperty(
      '@nestjs/cache-manager',
    );
    expect(rootWithoutCache.dependencies).not.toHaveProperty('cache-manager');
    expect(rootWithoutCache.dependencies).not.toHaveProperty('@nestjs/event-emitter');
    expect(rootWithoutCache.dependencies).not.toHaveProperty('@opentelemetry/api');
  });

  it('builds an exact consumer manifest around the actual tarball', () => {
    const tarballPath = path.resolve('/tmp/nestarc-tenancy.tgz');
    const manifest = createConsumerManifest(
      { name: 'fixture', private: true },
      PACKAGE_CONSUMER_PROFILES[1],
      tarballPath,
    );

    expect(manifest.dependencies).toEqual({
      '@nestarc/tenancy': `file:${tarballPath}`,
      '@nestjs/common': '11.2.1',
      '@nestjs/core': '11.2.1',
      '@prisma/client': '7.10.1',
      'reflect-metadata': '0.2.2',
      rxjs: '7.8.2',
    });
    expect(manifest.devDependencies).toEqual({
      '@types/node': '22.20.1',
      typescript: '5.9.3',
    });
  });

  it.each(['.', 'examples/starter'])('keeps %s independently installable', (dir) => {
    const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    assertStandaloneDependencies(read('package.json'), read('package-lock.json'));
  });

  it('rejects sibling peers, aliases and nested packages even when omitted at runtime', () => {
    const sibling = '@nestarc/other';
    const lock = { packages: {} };
    expect(() => assertStandaloneDependencies({ peerDependencies: { [sibling]: '*' } }, lock))
      .toThrow(sibling);
    expect(() => assertStandaloneDependencies({ dependencies: { alias: 'npm:@nestarc/other@1' } }, lock))
      .toThrow(sibling);
    expect(() => assertStandaloneDependencies({}, {
      packages: { 'node_modules/parent/node_modules/@nestarc/other': {} },
    })).toThrow(sibling);
  });

  it('checks emitted runtime and type imports without matching CLI text or self imports', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenancy-imports-'));
    try {
      const dist = path.join(dir, 'dist');
      fs.mkdirSync(dist);
      const write = (name: string, text: string) => fs.writeFileSync(path.join(dist, name), text);
      write('index.js', 'require("@nestarc/tenancy/testing"); console.log("@nestarc/tenancy doctor");');
      expect(() => assertStandaloneBuild(dir)).not.toThrow();
      write('index.d.ts', 'import type { Example } from "@nestarc/other/types";');
      expect(() => assertStandaloneBuild(dir)).toThrow('@nestarc/other');
      write('index.d.ts', 'export {};');
      write('index.js', 'const value = require("@nestarc/other");');
      expect(() => assertStandaloneBuild(dir)).toThrow('@nestarc/other');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

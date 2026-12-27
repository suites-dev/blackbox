import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { promisify } from 'node:util';
import { test } from 'vitest';
import { packageDirectory, consumer } from '../test-fixtures/consumer.js';
import { blackboxSkill } from './skills.js';

const execFileAsync = promisify(execFile);
test('composes default package skills through the separately installed CLI', async (context) => {
  const manifest = JSON.parse(await readFile(join(packageDirectory, 'package.json'), 'utf8'));
  assert.equal(manifest.bin, undefined, 'the main package must not publish an executable');
  const executable = await consumer(context);
  const { stdout } = await execFileAsync(
    process.execPath,
    [executable, 'skills', 'list', '--json'],
    { cwd: tmpdir(), encoding: 'utf8' },
  );

  const result = JSON.parse(stdout);
  assert.equal(result.kind, 'skill-list');
  assert.deepEqual(
    result.skills.map(({ name }: { name: string }) => name),
    ['blackbox', 'catalog', 'discovery'],
  );
  assert.deepEqual(result.skills[0], {
    name: 'blackbox',
    dependencies: [],
    integrations: [
      { name: 'discovery', available: true },
      { name: 'catalog', available: true },
    ],
  });
  assert.deepEqual(result.skills[1], { name: 'catalog', dependencies: [], integrations: [] });
  assert.equal(result.skills[2].integrations.length, 2);
  assert.deepEqual(result.skills[2].integrations[0], { name: 'catalog', available: true });
  assert.ok(
    result.skills[2].integrations
      .slice(1)
      .every(({ available }: { available: boolean }) => !available),
  );
});

test('copies the main package skill for all hosts without copying other skills', async (context) => {
  const executable = await consumer(context);
  const project = await realpath(await mkdtemp(join(tmpdir(), 'blackbox-entry-skill-')));
  context.onTestFinished(async () => rm(project, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile(join(packageDirectory, 'package.json'), 'utf8'));
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      executable,
      'skills',
      'install',
      'blackbox',
      '--codex',
      '--cursor',
      '--claude',
      '--gitignore',
      '--json',
    ],
    { cwd: project, encoding: 'utf8' },
  );
  const result = JSON.parse(stdout);
  assert.equal(result.ok, true);
  assert.deepEqual(result.source, { package: '@suites/blackbox', version: manifest.version });
  assert.deepEqual(result.results, [
    { agent: 'codex', kind: 'installed', path: join(project, '.agents/skills/blackbox') },
    { agent: 'cursor', kind: 'installed', path: join(project, '.agents/skills/blackbox') },
    { agent: 'claude', kind: 'installed', path: join(project, '.claude/skills/blackbox') },
  ]);
  for (const host of ['.agents', '.claude']) {
    assert.deepEqual(await readdir(join(project, host, 'skills')), ['blackbox']);
    const destination = join(project, host, 'skills/blackbox');
    const record = JSON.parse(
      await readFile(join(destination, '.blackbox-install.json'), 'utf8'),
    ) as {
      readonly sourcePackage: string;
      readonly version: string;
      readonly files: Readonly<Record<string, string>>;
    };
    assert.equal(record.sourcePackage, '@suites/blackbox');
    assert.equal(record.version, manifest.version);
    const expectedFiles = [
      'SKILL.md',
      'references/onboarding.md',
      'references/skill-installation.md',
    ];
    assert.deepEqual(Object.keys(record.files).sort(), expectedFiles);
    for (const file of expectedFiles) {
      const expected = await readFile(new URL(file, blackboxSkill.source));
      assert.deepEqual(await readFile(join(destination, file)), expected);
      assert.equal(
        record.files[file],
        `sha256:${createHash('sha256').update(expected).digest('hex')}`,
      );
    }
  }
  const ignored = await readFile(join(project, '.gitignore'), 'utf8');
  assert.match(ignored, /^\/\.agents\/skills\/blackbox\/$/mu);
  assert.match(ignored, /^\/\.claude\/skills\/blackbox\/$/mu);
});

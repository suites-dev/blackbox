import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type TestContext } from 'vitest';
import { consumer } from '../../test-fixtures/consumer.js';
import { catalog, reviewedInventory } from '../../test-fixtures/inventory.js';

const canary = 'secret-do-not-echo';
const rootFile = 'blackbox.config.yaml';
const folder = '.blackbox/discovery';
const base = catalog('checkout', 'checkout');

async function fixture(context: TestContext) {
  const cli = await consumer(context);
  const cwd = await mkdtemp(join(tmpdir(), 'bb-check-'));
  context.onTestFinished(async () => rm(cwd, { recursive: true, force: true }));
  const path = (name: string) => join(cwd, name);
  const write = (name: string, content: string) => writeFile(path(name), content);
  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, 'discovery', 'check', ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr + result.stdout).not.toContain(canary);
    return result;
  }
  function check(exit: number, ...args: string[]) {
    const { status, stdout, stderr } = run(...args, '--json');
    expect(status, stdout + stderr).toBe(exit);
    expect(stderr).toBe('');
    const value: unknown = JSON.parse(stdout);
    expect(value).toMatchObject({
      kind: 'infrastructure-discovery-check',
      scope: 'declared-catalog',
      status: ['valid', 'invalid', 'blocked'][exit],
      runtimeVerified: false,
      repositoryCoverageVerified: false,
      nextStep: expect.any(String),
    });
    return value;
  }
  async function prepare() {
    await mkdir(path(folder), { recursive: true });
    await write(rootFile, base);
    await write('compose.yml', 'services: {}');
    for (const id of ['selected', 'other']) {
      await write(folder + '/' + id + '.json', reviewedInventory());
    }
  }
  return { path, write, run, check, prepare };
}

test('checks all declared entries deterministically without asserting runtime or source coverage', async (context) => {
  const { check, prepare, run, write } = await fixture(context);
  await prepare();
  const valid = check(0);
  expect(valid).toMatchObject({
    entries: [
      {
        entry: 'other',
        status: 'valid',
        inventory: { coverage: 'reviewed', digest: expect.stringMatching(/^sha256:/u) },
      },
      { entry: 'selected', status: 'valid', diagnostics: [], omittedDiagnostics: 0 },
    ],
    catalogDigest: expect.stringMatching(/^sha256:/u),
    unmatchedInventoryCount: 0,
    diagnostics: [],
  });
  expect(check(0)).toEqual(valid);
  const human = run();
  expect(human.status).toBe(0);
  expect(human.stdout).toContain('selected');
  expect(human.stdout).toContain('runtime unverified');
  const help = run('--help');
  expect(help.status).toBe(0);
  expect(help.stdout).toContain('.blackbox/discovery/');
  expect(check(1, canary)).toMatchObject({ diagnostics: [{ code: 'usage' }] });
  await write(rootFile, catalog(canary, 'checkout'));
  expect(check(2)).toMatchObject({
    entries: [
      { entry: 'other', status: 'valid' },
      {
        entry: 'selected',
        status: 'blocked',
        diagnostics: [{ code: 'missing-in-catalog' }, { code: 'missing-in-inventory' }],
      },
    ],
  });
});

test('missing and unmatched files block even if every matched inventory is valid', async (context) => {
  const { check, prepare, path, write } = await fixture(context);
  expect(check(2)).toMatchObject({ diagnostics: [{ code: 'catalog-missing' }] });
  await write(rootFile, base);
  expect(check(2)).toMatchObject({
    entries: [{ diagnostics: [{ code: 'inventory-missing' }] }, { status: 'blocked' }],
  });
  await prepare();
  const extra = folder + '/' + canary + '.json';
  await write(extra, canary);
  expect(check(2)).toMatchObject({
    unmatchedInventoryCount: 1,
    diagnostics: [{ code: 'unmatched-inventory' }],
  });
  await rm(path(folder + '/other.json'));
  expect(check(2)).toMatchObject({
    unmatchedInventoryCount: 1,
    entries: [{ status: 'blocked' }, { status: 'valid' }],
  });
  await write(folder + '/other.json', '{"foo":"' + canary + '"}');
  expect(check(1)).toMatchObject({
    unmatchedInventoryCount: 1,
    entries: [
      { status: 'invalid', diagnostics: [{ code: 'inventory-invalid' }] },
      { status: 'valid' },
    ],
  });
});

test('rejects untrusted inventory paths, collisions, malformed and oversized input', async (context) => {
  const { check, prepare, path, write } = await fixture(context);
  await prepare();
  for (const text of [
    canary,
    '{"schemaVersion":1,"catalog":{"default":"x","entries":{}}}',
    base.padEnd(1048577),
    ...['../' + canary, 'con', 'OTHER', 'abc.', 'x'.repeat(129)].map((key) =>
      base.replace('"selected"', '"' + key + '"'),
    ),
  ]) {
    await write(rootFile, text);
    check(1);
  }
  await write(rootFile, base);
  const file = folder + '/selected.json';
  await write(file, reviewedInventory().padEnd(1048577));
  expect(check(1)).toMatchObject({ entries: [{ status: 'valid' }, { status: 'invalid' }] });
  await rm(path(file));
  await symlink(path(folder + '/other.json'), path(file));
  expect(check(1)).toMatchObject({ diagnostics: [{ code: 'unsafe-file' }] });
  await rm(path(folder), { recursive: true });
  await symlink(path('.'), path(folder));
  expect(check(1)).toMatchObject({ diagnostics: [{ code: 'unsafe-directory' }] });
});

test('surfaces partial evidence, absent service bindings and truncated diagnostics', async (context) => {
  const { check, prepare, write, path } = await fixture(context);
  await prepare();
  const document = JSON.parse(reviewedInventory());
  document.coverage = 'partial';
  document.evidence.unknown = { kind: 'unresolved', reasonCode: 'private-injection-unverified' };
  document.unresolvedEvidenceIds = ['unknown'];
  document.nodes.web.service = null;
  const file = folder + '/other.json';
  await write(file, JSON.stringify(document));
  expect(check(2)).toMatchObject({
    entries: [
      {
        status: 'blocked',
        diagnostics: expect.arrayContaining([
          expect.objectContaining({ code: 'partial-coverage' }),
          expect.objectContaining({ code: 'unresolved-evidence' }),
          expect.objectContaining({ code: 'missing-service' }),
        ]),
      },
      { status: 'valid' },
    ],
  });
  await write(file, reviewedInventory());
  const config = JSON.parse(base);
  config.catalog.entries.other.acquisition.files = Array.from(
    { length: 10 },
    (_, i) => canary + String(i) + '.yaml',
  );
  await write(rootFile, JSON.stringify(config));
  expect(check(2)).toMatchObject({
    entries: [
      {
        omittedDiagnostics: 4,
        diagnostics: expect.arrayContaining([
          expect.objectContaining({ code: 'compose-unavailable' }),
        ]),
      },
      { status: 'valid' },
    ],
  });
  await write(rootFile, base);
  await rm(path('compose.yml'));
  await symlink(path(rootFile), path('compose.yml'));
  expect(check(1)).toMatchObject({ entries: [{ status: 'invalid' }, { status: 'invalid' }] });
});

test('caps scanning and never follows a dangling catalog link', async (context) => {
  const { check, prepare, path, write } = await fixture(context);
  await symlink(path(canary), path(rootFile));
  expect(check(1)).toMatchObject({ diagnostics: [{ code: 'catalog-unreadable' }] });
  await rm(path(rootFile));
  await prepare();
  const big = JSON.parse(base);
  for (let i = 0; i < 63; i++) {
    big.catalog.entries['extra-' + String(i)] = big.catalog.entries.selected;
  }
  await write(rootFile, JSON.stringify(big));
  expect(check(1)).toMatchObject({ diagnostics: [{ code: 'catalog-limit' }] });
  await write(rootFile, base);
  for (let i = 0; i < 255; i++) {
    await write(folder + '/note-' + String(i) + '.txt', '');
  }
  expect(check(1)).toMatchObject({ diagnostics: [{ code: 'directory-limit' }] });
});

test('keeps nested audits separate without hiding missing or invalid inventories', async (context) => {
  const { check, prepare, path, write } = await fixture(context);
  await prepare();
  const audit = folder + '/' + canary;
  await mkdir(path(audit));
  // Contents stay outside the scan. A recursive walk would encounter a link and invalid JSON.
  await write(audit + '/audit.json', canary);
  await symlink(path(rootFile), path(audit + '/nested.json'));
  const warning = { diagnostics: [{ code: 'nested-directory' }], unmatchedInventoryCount: 0 };
  expect(check(2)).toMatchObject({
    ...warning,
    entries: [
      { entry: 'other', status: 'valid' },
      { entry: 'selected', status: 'valid' },
    ],
  });
  await rm(path(folder + '/selected.json'));
  expect(check(2)).toMatchObject({
    ...warning,
    entries: [
      { status: 'valid' },
      { entry: 'selected', diagnostics: [{ code: 'inventory-missing' }] },
    ],
  });
  await write(folder + '/other.json', canary);
  expect(check(1)).toMatchObject({
    ...warning,
    entries: [
      { entry: 'other', status: 'invalid', diagnostics: [{ code: 'inventory-invalid' }] },
      { status: 'blocked' },
    ],
  });
  await symlink(path(audit), path(folder + '/direct-link'));
  expect(check(1)).toMatchObject({ diagnostics: [{ code: 'unsafe-file' }] });
});

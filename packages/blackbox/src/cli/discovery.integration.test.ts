import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalog, reviewedInventory } from '../../test-fixtures/inventory.js';
import { consumer } from '../../test-fixtures/consumer.js';
import { expect, test, type TestContext } from 'vitest';

const filename = 'inventory.json';
const canary = 'private-canary-do-not-print';

function run(cli: string, cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
  });
  expect(result.error).toBeUndefined();
  expect(result.stderr + result.stdout).not.toContain(canary);
  return result;
}

async function project(context: TestContext) {
  const cli = await consumer(context);
  const directory = await mkdtemp(join(tmpdir(), 'bb-inventory-'));
  context.onTestFinished(async () => rm(directory, { recursive: true, force: true }));
  const invoke = (...args: string[]) => run(cli, directory, 'discovery', 'validate', ...args);
  return { directory, invoke, cli };
}

test('installed discovery example exposes unresolved prerequisites without pretending to run', async (context) => {
  const { directory, invoke, cli } = await project(context);
  const installed = run(
    cli,
    directory,
    'skills',
    'install',
    'discovery',
    '--codex',
    '--yes',
    '--json',
  );
  expect(installed.status).toBe(0);
  const root = '.agents/skills/discovery';
  const instructions = await readFile(join(directory, root, 'SKILL.md'), 'utf8');
  expect(instructions).toContain('discovery validate');
  const input = root + '/examples/infrastructure.v1.json';
  const result = invoke(input, '--json');
  expect(result.status).toBe(2);
  expect(JSON.parse(result.stdout)).toMatchObject({
    kind: 'infrastructure-discovery-validation',
    status: 'blocked',
    runtimeVerified: false,
    catalog: { status: 'not-requested' },
    inventory: { coverage: 'partial' },
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: 'required-input' }),
      expect.objectContaining({ code: 'unresolved-evidence' }),
    ]),
  });
  const human = invoke(input);
  expect(human.status).toBe(2);
  expect(human.stdout).toContain('Runtime unverified');
  expect(human.stdout).toContain('Mandatory input');
  expect(human.stdout).not.toContain('FIXTURE_CONTROL_TOKEN');
});

test('service comparison honors the explicit entry, detects drift in both directions and checks files', async (context) => {
  const { directory, invoke } = await project(context);
  const text = reviewedInventory();
  await writeFile(join(directory, filename), text);
  const compare = (entry: string) => invoke(filename, '--entry', entry, '--json');
  const absent = compare('selected');
  expect(absent.status).toBe(2);
  expect(absent.stdout).toContain('catalog-unavailable');
  await writeFile(join(directory, 'blackbox.config.yaml'), catalog('checkout', canary));
  expect(compare('selected').stdout).toContain('compose-unavailable');
  await writeFile(join(directory, 'compose.yml'), 'services: { checkout: { image: example } }\n');
  const match = compare('selected');
  expect(match.status).toBe(0);
  expect(JSON.parse(match.stdout)).toMatchObject({
    status: 'valid',
    runtimeVerified: false,
    diagnostics: [],
    inventory: {
      coverage: 'reviewed',
      digest: 'sha256:' + createHash('sha256').update(text).digest('hex'),
    },
    catalog: { status: 'compared', participantCount: 1 },
  });
  expect(compare('selected').stdout).toBe(match.stdout);
  const mismatch = compare('other');
  expect(mismatch.status).toBe(2);
  expect(mismatch.stdout).toContain('missing-in-catalog');
  expect(mismatch.stdout).toContain('missing-in-inventory');
  expect(compare(canary).stdout).toContain('entry-missing');
  await writeFile(join(directory, 'blackbox.config.yaml'), 'broken: [' + canary);
  expect(compare('selected').stdout).toContain('catalog-invalid');
});

test('rejects malformed and duplicate inventory members, nonlocal input and symlinks without disclosure', async (context) => {
  const { directory, invoke } = await project(context);
  const path = join(directory, filename);
  for (const bad of [
    '{"' + canary + '":',
    '{"' + canary + '":1}',
    reviewedInventory().replace('{', '{"kind":"' + canary + '",'),
  ]) {
    await writeFile(path, bad);
    const result = invoke(filename, '--json');
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'invalid',
      runtimeVerified: false,
      inventory: null,
      diagnostics: [{ code: 'inventory-invalid' }],
    });
  }
  await writeFile(path, reviewedInventory());
  await mkdir(join(directory, 'nested'));
  await symlink(path, join(directory, 'linked.json'));
  for (const unsafe of [path, 'nested/../inventory.json', 'linked.json']) {
    const result = invoke(unsafe, '--json');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('inventory-unreadable');
  }
  // Valid JSON with trailing whitespace would pass if the reader silently truncated it.
  await writeFile(path, reviewedInventory().padEnd(1048577));
  const oversized = invoke(filename, '--json');
  expect(oversized.status).toBe(1);
  expect(oversized.stdout).toContain('inventory-unreadable');
  await writeFile(path, Buffer.concat([Buffer.from(reviewedInventory()), Buffer.from([0xff])]));
  const invalidBytes = invoke(filename, '--json');
  expect(invalidBytes.status).toBe(1);
  expect(invalidBytes.stdout).toContain('inventory-unreadable');
  const usage = invoke('--json');
  expect(usage.status).toBe(1);
  expect(usage.stdout).toContain('usage');
});

test('a missing startup binding blocks even when its input was also removed', async (context) => {
  const { directory, invoke } = await project(context);
  const d = JSON.parse(reviewedInventory());
  d.nodes.db = {
    kind: 'resource',
    repositoryId: null,
    ownership: 'third-party',
    management: 'managed',
    lifecycle: 'capsule-owned',
    service: 'db',
    evidenceIds: ['source'],
  };
  d.edges.database = {
    kind: 'requires',
    from: 'web',
    to: 'db',
    phase: 'startup',
    protocol: 'tcp',
    purpose: 'operation',
    necessity: 'mandatory',
    condition: null,
    bindingId: null,
    evidenceIds: ['source'],
  };
  const inspect = async () => {
    await writeFile(join(directory, filename), JSON.stringify(d));
    return invoke(filename, '--json');
  };
  const missing = await inspect();
  expect(missing.status).toBe(2);
  expect(JSON.parse(missing.stdout)).toMatchObject({
    runtimeVerified: false,
    diagnostics: [{ code: 'startup-binding' }],
  });
  d.edges.database.fixedBindingEvidenceId = 'source';
  expect((await inspect()).status).toBe(0);
  d.nodes.db.lifecycle = 'external';
  expect((await inspect()).status).toBe(2);
  delete d.edges.database.fixedBindingEvidenceId;
  d.nodes.db.lifecycle = 'capsule-owned';
  d.inputs.host = {
    name: 'DB_HOST',
    consumers: ['web'],
    roles: ['connectivity'],
    valueType: 'identifier',
    sensitivity: 'public',
    necessity: 'mandatory',
    phase: 'startup',
    availability: 'present',
    resolution: { kind: 'project-reference', ref: 'source' },
    evidenceIds: ['source'],
  };
  expect((await inspect()).status).toBe(2);
  d.edges.database.bindingId = 'host';
  expect((await inspect()).status).toBe(0);
});

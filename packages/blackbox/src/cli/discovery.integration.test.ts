import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

function catalog(service: string) {
  const participant = 'web';
  const entry = {
    kind: 'subsystem',
    acquisition: { adapter: 'docker-compose@1', files: ['compose.yml'] },
    entrypoint: {
      participant,
      protocol: 'http',
      containerPort: 8080,
      readiness: { path: '/health', timeoutMs: 1000 },
    },
    participants: { web: { service, role: 'entrypoint', runtime: 'node' } },
    drivers: {},
    observation: {
      policyId: 'none',
      boundaries: [],
      requiredBoundaries: [],
      terminalObservationWindowMs: 0,
      redaction: { requestBodies: 'not-captured', headers: [], dynamicIdentifiers: 'omitted' },
    },
  };
  return JSON.stringify({
    schemaVersion: 1,
    catalog: {
      default: 'other',
      entries: {
        selected: entry,
        other: {
          ...entry,
          participants: { web: { service: canary, role: 'entrypoint', runtime: 'node' } },
        },
      },
    },
  });
}

function reviewedInventory() {
  return (
    JSON.stringify({
      schemaVersion: 1,
      kind: 'infrastructure-discovery',
      id: 'shop',
      coverage: 'reviewed',
      repositories: { shop: { repository: 'org/shop', revision: 'a'.repeat(40) } },
      evidence: {
        source: { kind: 'source', repositoryId: 'shop', path: 'app.ts', locator: 'main' },
      },
      nodes: {
        web: {
          kind: 'participant',
          repositoryId: 'shop',
          ownership: 'project',
          lifecycle: 'capsule-owned',
          management: 'managed',
          evidenceIds: ['source'],
          service: 'checkout',
          bootstrap: 'none',
          readiness: { kind: 'http', port: 8080, path: '/health' },
        },
      },
      edges: {},
      inputs: {},
      unresolvedEvidenceIds: [],
    }) + '\n'
  );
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
  await writeFile(join(directory, 'blackbox.config.yaml'), catalog('checkout'));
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

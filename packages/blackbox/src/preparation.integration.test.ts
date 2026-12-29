import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type TestContext } from 'vitest';
import { consumer } from '../test-fixtures/consumer.js';
import { catalog, reviewedInventory } from '../test-fixtures/inventory.js';

async function installedPreparationGuide(cwd: string) {
  const read = (name: string) => readFile(join(cwd, '.agents/skills', name), 'utf8');
  const entry = await read('blackbox/SKILL.md');
  const onboarding = await read('blackbox/references/onboarding.md');
  const discovery = await read('discovery/SKILL.md');
  expect(entry).toContain('references/onboarding.md');
  expect(onboarding).toMatch(/No behavior specified[^#]+#repository-preparation/u);
  expect(onboarding).toMatch(/user names a behavior[^#]+#behavior-verification/u);
  const [setup, behavior] = onboarding.split('## Behavior verification');
  const preparation = setup.split('## Repository preparation')[1];
  expect(preparation).toContain('workspace coverage');
  expect(preparation).not.toContain('capsule run');
  expect(preparation).toContain('Check installed runtime support');
  expect(preparation).toContain('block that path before traffic');
  expect(behavior).toContain('capsule run');
  expect(discovery).toContain('references/preparation.md');
  expect(discovery).toContain('skills/boundary/SKILL.md');
  for (const route of ['initial-setup', 'reconcile']) {
    expect(await read('discovery/skills/' + route + '/SKILL.md')).toContain(
      'references/preparation.md',
    );
  }
  const guide = await read('discovery/references/preparation.md');
  expect(guide).toContain('included, excluded or unresolved');
  expect(guide).toContain('missing revision blocks');
  expect(guide).toContain('blackbox discovery check --json');
  expect(guide).toContain('runtimeVerified: false');
  expect(guide).toContain('declaredCapabilities');
  expect(guide).toContain('An empty driver map is valid');
  expect(guide).toContain('blackbox inst install --help');
  return guide;
}

test('installed preparation route checks each scope without selecting a business scenario', async (context) => {
  const cli = await consumer(context);
  const cwd = await mkdtemp(join(tmpdir(), 'blackbox-preparation-'));
  context.onTestFinished(async () => rm(cwd, { recursive: true, force: true }));
  const invoke = (args: string[], status = 0) => {
    const run = spawnSync(process.execPath, [cli, ...args, '--json'], {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status, run.stderr).toBe(status);
    return JSON.parse(run.stdout);
  };
  for (const skill of ['blackbox', 'discovery']) {
    expect(invoke(['skills', 'install', skill, '--codex', '--yes']).ok).toBe(true);
  }
  const guide = await installedPreparationGuide(cwd);

  // Run only these known static invocations, never commands parsed from Markdown.
  await writeFile(join(cwd, 'blackbox.config.yaml'), catalog('checkout', 'shipping'));
  await writeFile(
    join(cwd, 'compose.yml'),
    'services: { checkout: { image: example }, shipping: { image: example } }\n',
  );
  expect(guide).toContain('blackbox catalog validate --json');
  expect(invoke(['catalog', 'validate']).ok).toBe(true);
  expect(guide).toContain(
    'blackbox discovery validate .blackbox/discovery/ENTRY.json --entry ENTRY --json',
  );
  await mkdir(join(cwd, '.blackbox/discovery'), { recursive: true });
  // The same inventory is valid for one scope but omits the other service.
  for (const [name, expected] of [
    ['selected', 0],
    ['other', 2],
  ] as const) {
    const file = '.blackbox/discovery/' + name + '.json';
    await writeFile(join(cwd, file), reviewedInventory());
    const result = invoke(['discovery', 'validate', file, '--entry', name], expected);
    expect(result).toMatchObject({
      catalog: { status: 'compared' },
      status: expected === 0 ? 'valid' : 'blocked',
      runtimeVerified: false,
    });
    if (name === 'other') {
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'missing-in-catalog' }),
      );
    }
  }
  expect(invoke(['discovery', 'check'], 2)).toMatchObject({
    kind: 'infrastructure-discovery-check',
    status: 'blocked',
    entries: [
      { entry: 'other', status: 'blocked' },
      { entry: 'selected', status: 'valid' },
    ],
    runtimeVerified: false,
    repositoryCoverageVerified: false,
  });
});

async function capabilityFixture(context: TestContext) {
  const cli = await consumer(context);
  const cwd = await mkdtemp(join(tmpdir(), 'blackbox-capabilities-'));
  context.onTestFinished(async () => rm(cwd, { recursive: true, force: true }));
  const canary = 'never-echo';
  const run = (status: number, ...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(status);
    expect(result.stdout + result.stderr).not.toContain(canary);
    return result.stdout;
  };
  const check = (exit: number) => JSON.parse(run(exit, 'discovery', 'check', '--json'));
  const config = JSON.parse(catalog('checkout', 'checkout'));
  const save = () => writeFile(join(cwd, 'blackbox.config.yaml'), JSON.stringify(config));
  const folder = join(cwd, '.blackbox/discovery');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(cwd, 'compose.yml'),
    'services: { checkout: { image: example }, worker: { image: example }, db: { image: postgres } }',
  );
  await writeFile(join(folder, 'other.json'), reviewedInventory());
  await save();
  return { save, check, run, config, folder, cli, cwd, canary };
}

test('optional declarations do not change static outcomes or hide inventory gaps', async (context) => {
  const { save, check, run, config, folder } = await capabilityFixture(context);
  expect(check(2)).toMatchObject({
    entries: [
      {
        entry: 'other',
        status: 'valid',
        declaredCapabilities: {
          startupCheck: 'http-status',
          applicationParticipants: 1,
          activationReferences: 0,
          drivers: 0,
          traceContextDrivers: 0,
          mockDeclarations: 0,
          review: expect.stringContaining('Node instrumentation'),
        },
      },
      {
        entry: 'selected',
        status: 'blocked',
        diagnostics: [{ code: 'inventory-missing' }],
        declaredCapabilities: { review: 'Resolve the entry diagnostics first.' },
      },
    ],
  });
  await writeFile(join(folder, 'selected.json'), reviewedInventory());
  expect(check(0)).toMatchObject({
    status: 'valid',
    runtimeVerified: false,
    repositoryCoverageVerified: false,
  });
  expect(run(0, 'discovery', 'check')).toContain('0/1 application participants');
  const target = config.catalog.entries.selected;
  target.participants.web.activation = 'observe';
  await save();
  expect(check(1)).toMatchObject({ entries: [], diagnostics: [{ code: 'catalog-invalid' }] });
});

test('distinguishes declarations from available runtime support and rejects stale references', async (context) => {
  const { save, check, run, config, folder, cli, cwd, canary } = await capabilityFixture(context);
  const target = config.catalog.entries.selected;
  target.participants.web.activation = 'observe';
  config.activations = {
    observe: {
      ref: '.blackbox/instrumentation/instrumentation.js',
      adapter: 'node-preload',
      version: 1,
    },
  };
  target.participants.worker = { role: 'application', service: 'worker', runtime: canary };
  target.participants.db = { role: 'dependency', service: 'db', runtime: 'postgres' };
  target.mocks = { mail: { participant: 'worker', environment: 'MAIL_URL' } };
  const request = {
    kind: 'project-driver',
    runtime: 'node',
    ref: '.blackbox/drivers/app.mjs',
    target: { kind: 'participant', participant: 'web', protocol: 'http', containerPort: 8080 },
    execution: { kind: 'host' },
    propagation: { kind: 'w3c-trace-context-propagation', carrier: 'http-headers' },
  };
  target.drivers = {
    request,
    inspect: {
      ...request,
      propagation: { kind: 'shared-state-propagation-unsupported', resource: canary },
    },
  };
  const inventory = JSON.parse(reviewedInventory());
  inventory.nodes.worker = {
    ...inventory.nodes.web,
    service: 'worker',
    readiness: { kind: 'process' },
  };
  inventory.nodes.database = {
    ...inventory.nodes.web,
    service: 'db',
    readiness: { kind: 'process' },
  };
  await writeFile(join(folder, 'selected.json'), JSON.stringify(inventory));
  await save();
  const result = check(0);
  expect(result.entries[1]).toMatchObject({
    entry: 'selected',
    status: 'valid',
    declaredCapabilities: {
      applicationParticipants: 2,
      activationReferences: 1,
      drivers: 2,
      traceContextDrivers: 1,
      mockDeclarations: 1,
      review: expect.stringMatching(/Participant #3 .*installed adapters/u),
    },
  });
  expect(result.runtimeVerified).toBe(false);
  expect(run(0, 'discovery', 'check')).toContain('Drivers 2 (1 declaring W3C trace context)');
  // Discovery counts declarations. The authoritative catalog validator must reject missing assets.
  const validation = spawnSync(process.execPath, [cli, 'catalog', 'validate', '--json'], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
  });
  expect(validation.status).toBe(1);
  // oclif wraps errors at terminal width, including inside JSON property values.
  const error = validation.stderr.replaceAll(/\n[ ]*›[ ]*/gu, '');
  expect(error).toContain('referenced-input-invalid');
  expect(error).toContain('.blackbox/drivers/app.mjs');
  expect(error).toContain('.blackbox/instrumentation/instrumentation.js');
  expect(error).toContain('node-preload');
  target.participants.worker.activation = 'observe';
  await save();
  expect(check(0).entries[1].declaredCapabilities).toMatchObject({
    activationReferences: 2,
    review: expect.stringContaining('blackbox catalog validate'),
  });
  request.target.participant = 'missing';
  await save();
  expect(check(1)).toMatchObject({ entries: [], diagnostics: [{ code: 'catalog-invalid' }] });
});

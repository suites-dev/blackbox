import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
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

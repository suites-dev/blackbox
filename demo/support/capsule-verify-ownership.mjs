// Independent observations for the packed verification journey. Never select the
// current Capsule or act on a name discovered by scanning Docker.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const project = fileURLToPath(new URL('../../e2e/', import.meta.url));
const experiments = join(project, '.blackbox/experiments');
const image = 'sut-payment-mock:local';
const acquired = new Set();
const tokens = new Map();

function docker(...args) {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    }).trim();
  } catch {
    // Errors from inspect can carry raw environment values.
    throw new Error('Docker ' + args.slice(0, 2).join(' ') + ' failed');
  }
}

export function imageBaseline() {
  return docker('image', 'ls', '--no-trunc', '-q', '--filter', 'reference=' + image);
}

export function releaseImages(baseline) {
  const current = imageBaseline();
  if (current !== baseline) {
    assert.ok(acquired.has(current), 'Refusing to replace an unowned image');
    if (baseline) docker('image', 'tag', baseline, image);
    else docker('image', 'rm', image);
  }
  assert.equal(imageBaseline(), baseline, 'Payment image baseline changed');
}

export function sessions() {
  if (!existsSync(experiments)) return [];
  return readdirSync(experiments)
    .filter((name) => name.startsWith('capsule-'))
    .sort();
}

function readSession(directory) {
  const path = join(experiments, directory, 'session.json');
  if (!existsSync(path)) return;
  const record = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(directory, 'capsule-' + record.sessionId);
  assert.match(record.sessionId, /^[a-z]+-[a-z]+-[a-z]+(?:-[0-9]{12})?$/u);
  assert.equal(record.system, 'payment-mock');
  return record;
}

function assertOwner(record, child) {
  assert.equal(record.manager.kind, 'started');
  assert.ok(Number.isSafeInteger(record.manager.pid) && record.manager.pid > 1);
  assert.equal(child.exitCode, null);
  const parent = execFileSync('ps', ['-p', String(record.manager.pid), '-o', 'ppid=']);
  assert.equal(Number(parent), child.pid, 'Manager must belong to this CLI invocation');
}

function inspect({ containerId, projectName, port }) {
  const format = [
    '{{.Id}} {{.State.Running}} {{.RestartCount}} {{.Image}}',
    '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}}',
    '{{json (index .NetworkSettings.Ports "8080/tcp")}}',
    '{{range .Config.Env}}{{if eq (index (split . "=") 0) "FIXTURE_CONTROL_TOKEN"}}{{println .}}{{end}}{{end}}',
  ].join('\n');
  const [identity, labels, ports, ...credentials] = docker(
    'container',
    'inspect',
    '--format',
    format,
    containerId,
  ).split('\n');
  const [id, running, restarts, imageId] = identity.split(' ');
  assert.equal(id, containerId);
  assert.equal(labels, projectName + ' payment-mock');
  assert.equal(running, 'true');
  assert.equal(restarts, '0');
  assert.match(imageId, /^sha256:[0-9a-f]{64}$/u);
  assert.deepEqual(JSON.parse(ports), [{ HostIp: '127.0.0.1', HostPort: String(port) }]);
  acquired.add(imageId);
  assert.equal(credentials.length, 1);
  const token = credentials[0].slice('FIXTURE_CONTROL_TOKEN='.length);
  assert.ok(token.length >= 32 && token !== 'demo-fixture-token', 'Private fixture token required');
  return token;
}

export async function running(before, child) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline && child.exitCode === null && !child.signalCode) {
    const fresh = sessions().filter((name) => !before.includes(name));
    assert.ok(fresh.length <= 1, 'Ambiguous session ownership');
    const record = fresh.length ? readSession(fresh[0]) : undefined;
    if (record?.state === 'running') {
      assertOwner(record, child);
      assert.equal(record.containers.length, 1);
      const { containerId, service } = record.containers[0];
      const { port } = record.entrypoint.value;
      assert.equal(service, 'payment-mock');
      assert.match(containerId, /^[a-f0-9]{64}$/u);
      assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
      const projectName = record.composeProject.value;
      assert.match(projectName, /^bb-[a-z0-9-]+-[a-f0-9]{16}$/u);
      const live = {
        sessionId: record.sessionId,
        executionId: record.executionId,
        projectName,
        containerId,
        port,
      };
      const token = inspect(live);
      assert.ok(![...tokens.values()].includes(token), 'Each attempt needs a new credential');
      tokens.set(live.sessionId, token);
      return live;
    }
    await delay(100);
  }
  throw new Error('CLI exited or timed out before its payment Capsule became observable');
}

export function stopOwned(live, child) {
  const record = readSession('capsule-' + live.sessionId);
  assertOwner(record, child);
  assert.equal(record.state, 'running');
  assert.equal(record.containers[0].containerId, live.containerId);
  assert.ok(inspect(live) === tokens.get(live.sessionId));
  assert.equal(docker('container', 'stop', '--timeout', '2', live.containerId), live.containerId);
}

export function assertRedacted(text) {
  for (const token of tokens.values())
    assert.ok(!text.includes(token), 'Leaked attempt credential');
  assert.ok(!text.includes('demo-fixture-token'), 'Leaked fallback credential');
}

export async function probe(live, other) {
  const origin = 'http://127.0.0.1:' + live.port;
  const options = { redirect: 'error', signal: AbortSignal.timeout(5000) };
  const missing = await fetch(origin + '/health-missing', options);
  assert.equal(missing.status, 404);
  await missing.body.cancel();
  const health = await fetch(origin + '/health', options);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ready' });
  const state = (session) =>
    fetch(origin + '/fixture/state', {
      ...options,
      headers: { authorization: 'Bearer ' + tokens.get(session.sessionId) },
    });
  let crossTokenStatus = null;
  if (other) {
    const denied = await state(other);
    crossTokenStatus = denied.status;
    assert.equal(crossTokenStatus, 401);
    await denied.body.cancel();
  }
  const own = await state(live);
  assert.equal(own.status, 200);
  assert.deepEqual(await own.json(), { paymentIntents: [], refunds: [] });
  return {
    health: health.status,
    missing: missing.status,
    initialized: own.status,
    crossTokenStatus,
  };
}

export function assertReleased(live) {
  const record = readSession('capsule-' + live.sessionId);
  assert.equal(record.executionId, live.executionId);
  assert.equal(record.state, 'stopped');
  assert.equal(record.cleanup.kind, 'complete');
  assert.equal(existsSync(record.socketPath), false);
  const selector = 'label=com.docker.compose.project=' + live.projectName;
  assert.equal(docker('container', 'ls', '-aq', '--filter', selector), '');
  assert.equal(docker('network', 'ls', '-q', '--filter', selector), '');
  assert.equal(docker('volume', 'ls', '-q', '--filter', selector), '');
}

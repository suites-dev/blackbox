import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startCapsule } from '../../session/start.js';
import { retainVerificationReport } from '../report/index.js';
import { expect, it } from 'vitest';

import { verifyCapsuleEnvironment } from './index.js';
import { validateVerificationReceipt } from './types.js';
import { fixture, secret, worker } from './test-fixtures/runtime.js';

it('binds the acquired service, repeated live snapshots, bounded GET and verified cleanup to one session', async (context) => {
  const { input, runtime, requests, projectName, started } = await fixture(context);
  const outcome = await verifyCapsuleEnvironment(input, runtime);
  expect(runtime.start).toHaveBeenCalledWith(
    expect.objectContaining({ systemId: 'check', environment: { TOKEN: secret } }),
    true,
  );
  expect(runtime.inspect.mock.calls.length).toBeGreaterThanOrEqual(4);
  for (const [request] of runtime.inspect.mock.calls) {
    expect(request.projectName).toBe(projectName);
  }
  expect(requests).toEqual(['/health']);
  expect(runtime.stop).toHaveBeenCalledExactlyOnceWith({
    projectDirectory: '/virtual',
    sessionId: started.sessionId,
    reason: 'completed',
  });
  expect(outcome).toMatchObject({
    sessionId: started.sessionId,
    verdict: 'passed',
    cleanup: 'verified',
    diagnostics: [],
    checks: [{ actual: 'started' }, { actual: 'running' }, { actual: 'ready' }],
    requirementsDigest: input.requirementsDigest,
  });
  const serialized = JSON.stringify(outcome);
  expect(serialized).not.toContain(secret);
  expect(serialized).not.toContain(started.entrypoint.url);
  expect(validateVerificationReceipt(JSON.parse(serialized))).toBe(true);
  for (const alteration of [
    { checkedAt: 'today' },
    { sessionId: '../not-owned' },
    { checks: [] },
    { cleanup: 'unavailable' },
    { diagnostics: [secret] },
    { extra: secret },
    { verdict: 'failed' },
    { checks: [outcome.checks[0], outcome.checks[0], outcome.checks[2]] },
    { checks: outcome.checks.map((check) => ({ ...check, status: 'unavailable' })) },
  ]) {
    expect(validateVerificationReceipt({ ...outcome, ...alteration })).toBe(false);
  }
});

it.for([
  ['missing', []],
  ['identity-mismatch', [{ ...worker, containerId: 'replaced' }]],
  ['unhealthy', [{ ...worker, health: 'unhealthy' }]],
  ['not-running', [{ ...worker, state: 'exited' }]],
  ['not-running', [{ ...worker, state: 'paused' }]],
] as const)(
  'refuses a participant that changes during observation (%s)',
  async ([actual, containers], context) => {
    const { input, runtime, requests } = await fixture(context);
    runtime.inspect
      .mockResolvedValueOnce({ containers: [worker], resources: [] })
      .mockResolvedValueOnce({ containers, resources: [] });
    const result = await verifyCapsuleEnvironment(input, runtime);
    expect(result).toMatchObject({
      verdict: 'failed',
      cleanup: 'verified',
      checks: [{ actual: 'started' }, { actual }, { actual: 'not-probed' }],
    });
    expect(requests).toEqual([]);
    expect(runtime.stop).toHaveBeenCalledOnce();
    expect(validateVerificationReceipt(result)).toBe(true);
  },
);

it('fails when the owned participant disappears immediately after a healthy HTTP response', async (context) => {
  const { input, runtime, requests } = await fixture(context);
  runtime.inspect.mockImplementation(() =>
    Promise.resolve({
      containers: requests.length === 0 ? [worker] : [],
      resources: [],
    }),
  );
  const result = await verifyCapsuleEnvironment(input, runtime);
  expect(requests).toEqual(['/health']);
  expect(result).toMatchObject({
    verdict: 'failed',
    cleanup: 'verified',
    checks: [{ actual: 'started' }, { actual: 'missing' }, { actual: 'ready' }],
  });
});

it('refuses unavailable observations, drops untrusted error text and still tears down', async (context) => {
  const { input, runtime, requests } = await fixture(context);
  runtime.inspect.mockRejectedValueOnce(new Error(secret));
  const result = await verifyCapsuleEnvironment(input, runtime);
  expect(result).toMatchObject({
    verdict: 'inconclusive',
    cleanup: 'verified',
    diagnostics: ['inspection-unavailable', 'not-probed'],
  });
  expect(requests).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(secret);
});

it('checks independently for remaining project resources after successful stop', async (context) => {
  const { input, runtime } = await fixture(context);
  runtime.inspect.mockImplementation(() =>
    Promise.resolve({
      containers: [worker],
      resources: [{ kind: 'network', name: secret }],
    }),
  );
  const result = await verifyCapsuleEnvironment(input, runtime);
  expect(result).toMatchObject({
    verdict: 'failed',
    cleanup: 'failed',
    diagnostics: ['cleanup-failed'],
  });
  expect(JSON.stringify(result)).not.toContain(secret);
});

it('preserves the HTTP result if the post-stop Docker query fails', async (context) => {
  const { input, runtime } = await fixture(context);
  runtime.inspect.mockImplementation(() => {
    if (runtime.stop.mock.calls.length > 0) {
      throw new Error(secret);
    }
    return Promise.resolve({ containers: [worker], resources: [] });
  });
  const result = await verifyCapsuleEnvironment(input, runtime);
  expect(result).toMatchObject({
    verdict: 'inconclusive',
    cleanup: 'unavailable',
    checks: [{ actual: 'started' }, { actual: 'running' }, { actual: 'ready' }],
  });
});

it('reports a rejected startup under its admitted session and verifies cleanup', async (context) => {
  const { input, runtime, started } = await fixture(context);
  runtime.start.mockResolvedValueOnce({
    kind: 'capsule-invalid-state',
    state: 'start-failed',
    sessionId: started.sessionId,
    message: secret,
  });
  const result = await verifyCapsuleEnvironment(input, runtime);
  expect(result).toMatchObject({
    verdict: 'failed',
    cleanup: 'verified',
    sessionId: started.sessionId,
    diagnostics: ['start-failed', 'not-probed'],
  });
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(validateVerificationReceipt(result)).toBe(true);
});

it('awaits acquisition and performs owned teardown even if cancelled during startup', async (context) => {
  const { input, runtime, controller, started, requests } = await fixture(context);
  runtime.start.mockImplementationOnce(() => {
    controller.abort();
    return Promise.resolve(started);
  });
  const result = await verifyCapsuleEnvironment(input, runtime);
  expect(result).toMatchObject({
    verdict: 'inconclusive',
    cleanup: 'verified',
    diagnostics: ['cancelled', 'not-probed'],
  });
  expect(runtime.stop).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ sessionId: started.sessionId, reason: 'cancelled' }),
  );
  expect(requests).toEqual([]);
});

it('suppresses success after a source digest changes without losing the observations', async (context) => {
  const { input, runtime } = await fixture(context);
  const result = await verifyCapsuleEnvironment(
    { ...input, isCurrent: () => Promise.resolve(false) },
    runtime,
  );
  expect(result).toMatchObject({
    verdict: 'inconclusive',
    cleanup: 'verified',
    diagnostics: ['source-changed'],
    checks: [{ actual: 'source-changed' }, { actual: 'running' }, { actual: 'ready' }],
  });
  expect(validateVerificationReceipt(result)).toBe(true);
});

it('retains a cancelled pre-admission receipt without creating or stopping a session', async (context) => {
  const { input, runtime, controller } = await fixture(context);
  controller.abort();
  const result = await verifyCapsuleEnvironment(input, runtime);
  expect(result).toMatchObject({
    verdict: 'inconclusive',
    cleanup: 'not-started',
    sessionId: null,
    diagnostics: ['cancelled', 'not-probed'],
  });
  expect(runtime.start).not.toHaveBeenCalled();
  expect(runtime.stop).not.toHaveBeenCalled();
  expect(runtime.inspect).not.toHaveBeenCalled();
  expect(validateVerificationReceipt(result)).toBe(true);
});

it('a failed stop cannot pass even if the session record and Docker snapshot look clean', async (context) => {
  const { input, runtime } = await fixture(context);
  runtime.stop.mockRejectedValueOnce(new Error(secret));
  runtime.inspect.mockImplementation(() =>
    Promise.resolve({
      containers: runtime.stop.mock.calls.length > 0 ? [] : [worker],
      resources: [],
    }),
  );
  const result = await verifyCapsuleEnvironment(input, runtime);
  expect(result).toMatchObject({
    verdict: 'failed',
    cleanup: 'failed',
    diagnostics: ['cleanup-failed'],
    checks: [{ actual: 'started' }, { actual: 'running' }, { actual: 'ready' }],
  });
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(validateVerificationReceipt(result)).toBe(true);
});

it('retains a real pre-admission startup failure without targeting a placeholder session', async (context) => {
  const { input, runtime } = await fixture(context);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'verification-reservation-')));
  context.onTestFinished(() => rm(root, { recursive: true, force: true }));
  // The catalog was removed after preflight. The project still accepts attempt reports.
  runtime.start.mockImplementationOnce(startCapsule);
  const outcome = await verifyCapsuleEnvironment({ ...input, projectDirectory: root }, runtime);
  expect(runtime.start).toHaveBeenCalledOnce();
  expect(outcome).toMatchObject({
    verdict: 'failed',
    sessionId: null,
    cleanup: 'not-started',
    diagnostics: ['start-failed', 'not-probed'],
  });
  expect(runtime.stop).not.toHaveBeenCalled();
  expect(runtime.read).not.toHaveBeenCalled();
  expect(runtime.inspect).not.toHaveBeenCalled();
  const paths = await retainVerificationReport(root, outcome);
  expect(paths.json.startsWith(join(root, '.blackbox', 'verification', 'attempt-'))).toBe(true);
  expect(JSON.parse(await readFile(paths.json, 'utf8'))).toEqual(outcome);
  expect(await readFile(paths.html, 'utf8')).toContain('not admitted');
});

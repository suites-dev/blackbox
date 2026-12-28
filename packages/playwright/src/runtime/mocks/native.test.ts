import type { JSONReportSpec, JSONReportSuite } from '@playwright/test/reporter';
import { afterEach, expect, it } from 'vitest';

import {
  cleanupNativeRuns,
  eventString,
  eventsOf,
  runPlaywright,
} from '../../testing/system-sandbox-harness/native-runner.js';

function specs(suite: JSONReportSuite): JSONReportSpec[] {
  return [...suite.specs, ...(suite.suites ?? []).flatMap(specs)];
}

afterEach(cleanupNativeRuns);

it('keeps failed and retried mock evidence separate and rejects an unbound fixture', async () => {
  const run = await runPlaywright({
    configFile: 'mocks.config.ts',
    testFile: 'mocks.spec.ts',
    jsonReport: true,
    scenario: 'default',
  });
  if (run.reportKind !== 'json') {
    throw new Error('Missing Playwright JSON report');
  }
  expect(run.code, run.output).toBe(1);
  const cases = run.report.suites.flatMap(specs);
  expect(
    cases.map((spec) => spec.title),
    run.output,
  ).toEqual(['isolated journal per retry', 'requires an explicit mock binding']);
  const [bound, unbound] = cases;
  const attempts = bound.tests[0].results;
  expect(
    attempts.map((attempt) => attempt.status),
    run.output,
  ).toEqual(['failed', 'passed']);
  expect(attempts[0].errors[0].message).toContain('intentional retry after reset');
  expect(unbound.tests[0].results).toHaveLength(1);
  const missing = unbound.tests[0].results[0];
  expect(missing.errors[0].message).toContain('no HTTP mock bindings');
  expect(missing.attachments.map((a) => a.name)).not.toContain('blackbox-mock-interactions');
  expect(eventsOf(run, 'unbound-body')).toHaveLength(0);
  const starts = eventsOf(run, 'start').map((event) => eventString(event, 'executionId'));
  expect(new Set(starts).size).toBe(3);
  expect(eventsOf(run, 'stop').map((event) => eventString(event, 'executionId'))).toEqual(starts);
  expect(eventsOf(run, 'mock-body').map((event) => eventString(event, 'executionId'))).toEqual(
    starts.slice(0, 2),
  );
  const observed = {
    state: 'captured',
    total: 2,
    omitted: 0,
    calls: [
      { sequence: 1, method: 'POST', path: '/[REDACTED]', status: 422, matched: true },
      { sequence: 2, method: 'GET', path: '[unmatched]', status: 503, matched: false },
    ],
  };
  for (const [retry, attempt] of attempts.entries()) {
    const executionId = starts[retry];
    const evidence = attempt.attachments.filter((a) => a.name === 'blackbox-mock-interactions');
    expect(evidence).toHaveLength(1);
    const json = Buffer.from(evidence[0].body ?? '', 'base64').toString('utf8');
    expect(json).not.toContain('private-value');
    expect(JSON.parse(json)).toEqual({
      schemaVersion: 1,
      kind: 'mock-interactions',
      scope: 'sandbox',
      owner: expect.objectContaining({
        testId: bound.id,
        retry,
        sandboxId: executionId,
        executionId,
        sessionId: 'session-' + executionId,
      }),
      omittedDependencies: 0,
      dependencies: [
        {
          name: 'stripe',
          beforeReset: retry === 0 ? [observed] : [],
          omittedResets: 0,
          uncertainResets: 0,
          final: retry === 0 ? { state: 'captured', total: 0, omitted: 0, calls: [] } : observed,
        },
      ],
    });
  }
}, 30_000);

import { Script } from 'node:vm';
import { expect, it } from 'vitest';

import { emptyHistory, recordChange, recordJournal } from '../../../manager/mocks/history.js';
import { decodeCapsuleSessionRecord } from '../../../persistence/decoder.js';
import { projectCapsuleReport } from '../../document.js';
import { renderCapsuleHtml } from '../../html.js';
import { capsuleMocksScript } from '../../html/mocks.js';
import { serializeCapsuleReportDocument } from '../../serialization.js';
import { record, session, traces } from '../causality/causality.fixture.js';

const configured = recordChange(emptyHistory('payment'), {
  kind: 'configured',
  definition: 'approved',
});
const call = {
  sequence: 1,
  method: 'POST',
  path: '/v1/payment_intents',
  status: 201,
  matched: true,
  headers: { authorization: 'secret-token' },
  body: 'secret-body',
};
const first = recordJournal(configured, { total: 1, omitted: 0, calls: [call] });
const cleared = recordChange(first, { kind: 'reset' });
const missed = recordJournal(cleared, {
  total: 1,
  omitted: 0,
  calls: [{ ...call, matched: false, status: 503, path: '/secret-path?key=secret-query' }],
});

it('retains a reset and mismatches through session decoding and native JSON and HTML export', () => {
  const bytes = JSON.stringify({
    ...record,
    mocks: { omittedDependencies: 0, dependencies: [missed] },
  });
  const document = projectCapsuleReport({
    generatedAt: record.updatedAt,
    record: decodeCapsuleSessionRecord({ bytes }),
    activities: [],
    activityObservations: [],
    progress: [],
    observations: session([]),
    traceObservations: traces([]),
  });
  expect(document.mocks).toEqual({
    omittedDependencies: 0,
    dependencies: [
      {
        dependency: 'payment',
        total: 2,
        sinceReset: 1,
        omittedCalls: 0,
        omittedEvents: 0,
        events: [
          { kind: 'configured', definition: 'approved' },
          {
            kind: 'interaction',
            sequence: 1,
            method: 'POST',
            path: '/v1/payment_intents',
            status: 201,
            matched: true,
          },
          { kind: 'reset' },
          {
            kind: 'interaction',
            sequence: 1,
            method: 'POST',
            path: '[unmatched]',
            status: 503,
            matched: false,
          },
        ],
      },
    ],
  });
  for (const output of [
    bytes,
    serializeCapsuleReportDocument({ document }),
    renderCapsuleHtml({ report: document }),
  ]) {
    expect(output).not.toContain('secret-');
    expect(output).toContain('[unmatched]');
    expect(output).toContain('approved');
  }
});

it('renders mock operations as observations, including omissions and a failed sample', () => {
  const unavailable = recordChange(missed, { kind: 'unavailable' });
  const context = {
    data: { mocks: { omittedDependencies: 2, dependencies: [unavailable] } },
    output: null as unknown,
  };
  new Script(`
    const n=(tag,css,text)=>({text,children:[]}), badge=text=>text, p=text=>text;
    const title=(label,heading,detail)=>[label,heading,detail];
    function add(parent,...items){parent.children.push(...items);return parent;}
    ${capsuleMocksScript}
    output = [mockHistory({}),mockHistory(data)];
  `).runInNewContext(context);
  const rendered = JSON.stringify(context.output);
  expect(rendered).toMatch(/^\[null,/u);
  expect(rendered).toContain('2 mock dependencies omitted');
  expect(rendered).toContain('do not verify application behavior');
  expect(rendered).toContain('2 calls observed · 1 since reset · 0 calls omitted');
  expect(rendered).toMatch(
    /Configured.*approved.*Matched.*payment_intents.*Reset.*Mismatch.*503.*Unavailable/u,
  );
});

it('counts omitted provider calls once across repeated reads and bounded history evictions', () => {
  const batch = {
    total: 65,
    omitted: 1,
    calls: Array.from({ length: 64 }, (_, index) => ({ ...call, sequence: index + 2 })),
  };
  const partial = recordJournal(configured, batch);
  expect(partial).toMatchObject({ total: 65, omittedCalls: 1, omittedEvents: 0 });
  expect(recordJournal(partial, batch)).toEqual(partial);
  // An earlier observation still covers the call evicted by the provider.
  expect(recordJournal(first, batch)).toMatchObject({ total: 65, omittedCalls: 0 });
  const next = recordJournal(recordChange(partial, { kind: 'reset' }), batch);
  expect(next.events).toHaveLength(100);
  expect(next).toMatchObject({ total: 130, sinceReset: 65, omittedEvents: 30, omittedCalls: 31 });
});

it('rejects unexpected fields in retained mock events and redacts an unsafe matched path', () => {
  const bytes = JSON.stringify({
    ...record,
    mocks: {
      omittedDependencies: 0,
      dependencies: [{ ...missed, events: [{ kind: 'interaction', ...call }] }],
    },
  });
  expect(() => decodeCapsuleSessionRecord({ bytes })).toThrow('Invalid Capsule mock history');
  const history = recordJournal(configured, {
    total: 1,
    omitted: 0,
    calls: [{ ...call, path: '/pay?token=secret' }],
  });
  expect(history.events.at(-1)).toMatchObject({ path: '[redacted]' });
  expect(recordJournal(first, { total: 0, omitted: 0, calls: [] }).events.at(-1)).toEqual({
    kind: 'unavailable',
  });
});

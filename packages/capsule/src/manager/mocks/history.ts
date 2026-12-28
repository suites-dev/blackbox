import type { MockJournal } from '@suites/blackbox-mocks';

import type { CapsuleMockEvent, CapsuleMockHistory } from '../../model/mock-history.js';

const retainedLimit = 100;

type Interaction = Extract<CapsuleMockEvent, { kind: 'interaction' }>;
type Change = Exclude<CapsuleMockEvent, Interaction>;

export function emptyHistory(dependency: string): CapsuleMockHistory {
  return { dependency, total: 0, sinceReset: 0, omittedCalls: 0, omittedEvents: 0, events: [] };
}

function retained(
  history: CapsuleMockHistory,
  events: readonly CapsuleMockEvent[],
  counters: Pick<CapsuleMockHistory, 'total' | 'sinceReset'>,
): CapsuleMockHistory {
  const recent = events.slice(-retainedLimit);
  const calls = recent.filter((event) => event.kind === 'interaction').length;
  return {
    dependency: history.dependency,
    ...counters,
    events: recent,
    omittedEvents: history.omittedEvents + events.length - recent.length,
    omittedCalls: counters.total - calls,
  };
}

export function recordChange(history: CapsuleMockHistory, change: Change): CapsuleMockHistory {
  const event =
    change.kind === 'configured'
      ? ({ kind: change.kind, definition: change.definition } as const)
      : { kind: change.kind };
  return retained(history, [...history.events, event], {
    sinceReset: event.kind === 'reset' ? 0 : history.sinceReset,
    total: history.total,
  });
}

function interaction(call: MockJournal['calls'][number]): Interaction {
  // Project allowlisted scalars. Never retain arbitrary fields returned by a control endpoint.
  const { sequence, status, matched } = call;
  const path =
    matched && /^\/[A-Za-z0-9_./~-]{0,255}$/u.test(call.path)
      ? call.path
      : matched
        ? '[redacted]'
        : '[unmatched]';
  const method = /^(?:GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS)$/u.test(call.method)
    ? call.method
    : 'OTHER';
  return { kind: 'interaction', sequence, method, path, status, matched };
}

/** A provider may return only part of its journal. Never count overlapping reads twice. */
export function recordJournal(
  history: CapsuleMockHistory,
  journal: MockJournal,
): CapsuleMockHistory {
  if (
    !Number.isSafeInteger(journal.total) ||
    journal.total < history.sinceReset ||
    journal.omitted !== journal.total - journal.calls.length ||
    journal.omitted < 0
  ) {
    return recordChange(history, { kind: 'unavailable' });
  }
  let last = 0;
  for (const call of journal.calls) {
    if (
      !Number.isSafeInteger(call.sequence) ||
      call.sequence <= last ||
      call.sequence > journal.total
    ) {
      return recordChange(history, { kind: 'unavailable' });
    }
    last = call.sequence;
  }
  const fresh = journal.calls.filter((call) => call.sequence > history.sinceReset);
  return retained(history, [...history.events, ...fresh.map(interaction)], {
    total: history.total + (journal.total - history.sinceReset),
    sinceReset: journal.total,
  });
}

import { hasMocks } from '@suites/blackbox-mocks/sandbox';
import { loadMocks } from '@suites/blackbox-mocks';

import type { MockRequest } from '../../protocol.js';
import { historyFor, saveHistory } from './observation.js';
import { recordChange, recordJournal } from './history.js';
import type { RunningManager } from '../runtime.js';

/** Resolve authored definitions here. The IPC caller never gets the private control endpoint. */
export async function runMockRequest(
  manager: RunningManager,
  projectDirectory: string,
  request: MockRequest,
) {
  if (manager.record.sessionId !== request.sessionId || manager.record.state !== 'running') {
    throw new Error('Mock control requires this exact running Capsule');
  }
  const { mockNames, mocks } = hasMocks(manager.sandbox)
    ? manager.sandbox
    : { mockNames: [] as readonly string[], mocks: null };
  const { operation, dependency, definition, sessionId } = request;
  const result = { kind: 'capsule-mocks', sessionId, operation, dependency, definition };
  if (operation === 'list') {
    return { ...result, dependencies: mockNames };
  }
  if (
    !dependency ||
    !mockNames.includes(dependency) ||
    mocks === null ||
    !Object.hasOwn(mocks, dependency)
  ) {
    throw new Error(
      `BLOCKED: ${dependency ?? 'unknown'} is not bound. Declare a mock in the selected system before starting it.`,
    );
  }
  const peer = mocks[dependency];
  const previous = historyFor(manager, dependency);
  if (operation === 'use') {
    const definitions = await loadMocks({ projectDirectory, dependency });
    if (!definition || !Object.hasOwn(definitions, definition)) {
      throw new Error(`No matching export in .blackbox/mocks/${dependency}.ts`);
    }
    const before = recordJournal(previous, await peer.calls());
    await mocks.use(definitions[definition]);
    await saveHistory(
      manager,
      projectDirectory,
      recordChange(before, { kind: 'configured', definition }),
    );
    return result;
  }
  const journal = operation === 'reset' ? await peer.reset() : await peer.calls();
  const sampled = recordJournal(previous, journal);
  await saveHistory(
    manager,
    projectDirectory,
    operation === 'reset' ? recordChange(sampled, { kind: 'reset' }) : sampled,
  );
  return { ...result, journal };
}

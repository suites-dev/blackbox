import { hasMocks } from '@suites/blackbox-mocks/sandbox';

import type { CapsuleMockHistory, CapsuleMockSnapshot } from '../../model/mock-history.js';
import { emptyHistory, recordChange, recordJournal } from './history.js';
import { persist, transition, type RunningManager } from '../runtime.js';

const dependencyLimit = 8;

export function historyFor(manager: RunningManager, dependency: string): CapsuleMockHistory {
  const { mocks } = manager.record;
  const dependencies = mocks === undefined ? [] : mocks.dependencies;
  return dependencies.find((item) => item.dependency === dependency) ?? emptyHistory(dependency);
}

async function save(
  manager: RunningManager,
  projectDirectory: string,
  mocks: CapsuleMockSnapshot,
): Promise<void> {
  manager.record = await persist(
    projectDirectory,
    transition(manager.record, manager.record.state, { mocks }),
  );
}

/** Keep a stable subset in catalog order across commands, even when some providers fail. */
export async function saveHistory(
  manager: RunningManager,
  projectDirectory: string,
  history: CapsuleMockHistory,
): Promise<void> {
  if (!hasMocks(manager.sandbox)) {
    return;
  }
  const { mockNames } = manager.sandbox;
  const names = mockNames.slice(0, dependencyLimit);
  await save(manager, projectDirectory, {
    omittedDependencies: mockNames.length - names.length,
    dependencies: names.map((name) =>
      name === history.dependency ? history : historyFor(manager, name),
    ),
  });
}

/** Read owned peers in parallel, so a failed sample cannot prevent the Sandbox stopping. */
export async function sampleMocks(manager: RunningManager): Promise<CapsuleMockSnapshot | null> {
  if (!hasMocks(manager.sandbox)) {
    return null;
  }
  const { mockNames, mocks } = manager.sandbox;
  const dependencies = await Promise.all(
    mockNames.slice(0, dependencyLimit).map(async (name) => {
      const previous = historyFor(manager, name);
      try {
        return recordJournal(previous, await mocks[name].calls());
      } catch {
        // No provider error text crosses the evidence boundary.
      }
      return recordChange(previous, { kind: 'unavailable' });
    }),
  );
  return { omittedDependencies: mockNames.length - dependencies.length, dependencies };
}

export async function observeMocks(
  manager: RunningManager,
  projectDirectory: string,
): Promise<void> {
  const mocks = await sampleMocks(manager);
  if (mocks !== null) {
    await save(manager, projectDirectory, mocks);
  }
}

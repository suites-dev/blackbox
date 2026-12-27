import { hasMocks, type MockSandboxHandle } from '@suites/blackbox-mocks/sandbox';
import type { MockClient, MockJournal, Mocks } from '@suites/blackbox-mocks';

/** Catalog names are resolved at runtime. Only Sandbox owns the lifetime of the clients. */
export type BlackboxMocks = Pick<Mocks, 'use'> & Readonly<Record<string, MockClient>>;

const maxDependencies = 16;
const maxResets = 4;
const maxCalls = 32;

// Copy only the fields that are safe to persist. Never keep caller-owned mutable journals.
function metadata(journal: MockJournal) {
  const calls = journal.calls
    .slice(-maxCalls)
    .map(({ sequence, method, path, status, matched }) => ({
      sequence,
      method,
      path: path.split(/[?#]/u, 1)[0].slice(0, 256),
      status,
      matched,
    }));
  return {
    state: 'captured',
    total: journal.total,
    omitted: journal.omitted + journal.calls.length - calls.length,
    calls,
  } as const;
}

async function snapshot(client: MockClient) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // An unreachable controller must never block Sandbox disposal.
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Mock journal timeout'));
      }, 2_000);
    });
    return metadata(await Promise.race([client.calls(), timeout]));
  } catch {
    return { state: 'unavailable' } as const;
  } finally {
    clearTimeout(timer);
  }
}

function trackedClient(client: MockClient) {
  const beforeReset: ReturnType<typeof metadata>[] = [];
  let omittedResets = 0;
  let pending = 0;
  let failed = 0;
  return {
    exposed: Object.freeze({
      ...client,
      async reset() {
        pending++;
        try {
          const journal = await client.reset();
          beforeReset.push(metadata(journal));
          if (beforeReset.length > maxResets) {
            beforeReset.shift();
            omittedResets++;
          }
          return journal;
        } catch (error) {
          failed++;
          throw error;
        } finally {
          pending--;
        }
      },
    }),
    async capture(name: string) {
      const final = await snapshot(client);
      return {
        name,
        beforeReset: [...beforeReset],
        omittedResets,
        uncertainResets: pending + failed,
        final,
      };
    },
  };
}

export function attemptMocks(mocks: Mocks) {
  const names = Object.keys(mocks).filter((name) => name !== 'use' && name !== 'dispose');
  const clients = names.map((name) => ({ name, ...trackedClient(mocks[name]) }));
  const exposed = Object.fromEntries(clients.map(({ name, exposed }) => [name, exposed]));
  const fixture: BlackboxMocks = Object.freeze(
    Object.assign(exposed, { use: mocks.use.bind(mocks) }),
  );
  return {
    fixture,
    async capture() {
      const dependencies = await Promise.all(
        clients.slice(0, maxDependencies).map((client) => client.capture(client.name)),
      );
      return { dependencies, omittedDependencies: names.length - dependencies.length };
    },
  };
}

export type MockInteractions = Awaited<ReturnType<ReturnType<typeof attemptMocks>['capture']>>;

export type AttemptMockFixtures = Partial<Readonly<Record<'mocks', ReturnType<typeof attemptMocks>>>>;

export function mockFixtures(sandbox: MockSandboxHandle): AttemptMockFixtures {
  return hasMocks(sandbox) ? { mocks: attemptMocks(sandbox.mocks) } : {};
}

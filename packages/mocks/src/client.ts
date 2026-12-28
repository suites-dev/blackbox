import {
  check,
  dependencyName,
  literalPath,
  record,
  routes,
  validateMock,
  type MockDefinition,
} from './definition.js';

interface Address {
  readonly origin: string;
  readonly token: string;
}
export type MockEndpoint = Address | (Address & { readonly signal: AbortSignal });

export interface MockCall {
  readonly sequence: number;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly matched: boolean;
}

export interface MockJournal {
  readonly total: number;
  readonly omitted: number;
  readonly calls: readonly MockCall[];
}

function journal(raw: unknown): MockJournal {
  record(raw);
  const { total, omitted, calls } = raw;
  check(typeof total === 'number' && Number.isSafeInteger(total) && total >= 0);
  check(typeof omitted === 'number' && omitted === Math.max(0, total - 64));
  check(Array.isArray(calls) && calls.length === total - omitted);
  const receipts = calls.map((item: unknown, index) => {
    record(item);
    const { sequence, method, path, status, matched } = item;
    check(typeof sequence === 'number' && sequence === omitted + index + 1);
    check(typeof method === 'string' && /^[A-Z]{1,12}$/u.test(method));
    if (path !== '[unmatched]') {
      literalPath(path);
    }
    check(typeof status === 'number' && Number.isInteger(status) && status >= 200 && status < 600);
    check(
      typeof matched === 'boolean' &&
        (matched ? path !== '[unmatched]' : path === '[unmatched]' && status === 503),
    );
    return { sequence, method, path, status, matched };
  });
  return { total, omitted, calls: receipts };
}

async function readControl(response: Response): Promise<unknown> {
  if (response.status !== 200) {
    if (response.body !== null) {
      await response.body.cancel();
    }
    throw new Error('HTTP mock control failed');
  }
  check(response.body !== null);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      length += next.value.length;
      check(length <= 32_768);
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function client(name: string, endpoint: MockEndpoint, owner: AbortSignal) {
  const { origin, token } = endpoint;
  const signal = 'signal' in endpoint ? endpoint.signal : undefined;
  check(
    /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(origin) &&
      Number(origin.slice(origin.lastIndexOf(':') + 1)) <= 65535,
  );
  check(/^[a-f0-9]{32,128}$/iu.test(token));
  async function control(action: 'calls' | 'use' | 'reset', body: unknown): Promise<unknown> {
    const signals = [owner, AbortSignal.timeout(5000)];
    if (signal !== undefined) {
      signals.push(signal);
    }
    const abort = AbortSignal.any(signals);
    try {
      const response = await fetch(`${origin}/${action}`, {
        method: action === 'calls' ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify(body),
        signal: abort,
      });
      const value = await readControl(response);
      abort.throwIfAborted();
      return value;
    } catch {
      throw new Error(`HTTP mock ${name} ${action} is unavailable`);
    }
  }
  async function use(input: MockDefinition): Promise<void> {
    const definition = validateMock(input);
    check(definition.dependency === name);
    const result = await control('use', definition);
    record(result);
    check(result.configured === true);
  }
  return {
    ...routes(name, use),
    use,
    calls: async () => journal(await control('calls', undefined)),
    reset: async () => journal(await control('reset', {})),
  };
}

export type MockClient = ReturnType<typeof client>;
export type Mocks<Name extends string = string> = Readonly<Record<Name, MockClient>> & {
  use(definition: MockDefinition): Promise<void>;
  dispose(): void;
};

export function createMocks<Name extends string>(
  endpoints: Readonly<Record<Name, MockEndpoint>>,
): Mocks<Name> {
  const owner = new AbortController();
  const clients = Object.create(null) as Record<string, MockClient>;
  for (const name of Object.keys(endpoints)) {
    dependencyName(name);
    clients[name] = Object.freeze(client(name, endpoints[name as Name], owner.signal));
  }
  Object.defineProperties(clients, {
    use: {
      value: async (input: MockDefinition) => {
        const definition = validateMock(input);
        check(Object.hasOwn(clients, definition.dependency));
        await clients[definition.dependency].use(definition);
      },
    },
    dispose: {
      value: () => {
        owner.abort();
      },
    },
  });
  return Object.freeze(clients) as Mocks<Name>;
}

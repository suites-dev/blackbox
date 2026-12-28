import { types } from 'node:util';

export type Json =
  null | string | boolean | number | readonly Json[] | { readonly [key: string]: Json };
type Fields = Readonly<Record<string, string>>;
type Match =
  | { readonly kind: 'any' }
  | { readonly kind: 'json'; readonly value: Json }
  | { readonly kind: 'form'; readonly value: Fields };

export interface MockDefinition {
  readonly dependency: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly match: Match;
  readonly response: { readonly status: number; readonly headers: Fields; readonly body: Json };
}

export function check(condition: unknown): asserts condition {
  if (!condition) {
    throw new Error('Invalid HTTP mock data');
  }
}

export function dependencyName(value: unknown): asserts value is string {
  check(
    typeof value === 'string' &&
      /^[a-z][a-z0-9-]{0,62}$/u.test(value) &&
      !['dispose', 'use', 'then', 'constructor', 'prototype'].includes(value),
  );
}

export function literalPath(value: unknown): asserts value is string {
  check(
    typeof value === 'string' &&
      value.length <= 256 &&
      /^\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]*$/u.test(value) &&
      !value.split('/').some((part) => part === '.' || part === '..'),
  );
}

export function record(value: unknown): asserts value is Record<string, unknown> {
  check(typeof value === 'object' && value !== null && !Array.isArray(value));
}

function isScalar(value: unknown): boolean {
  return value === null || typeof value === 'boolean' || Number.isFinite(value);
}
function safeKey(key: PropertyKey): asserts key is string {
  check(typeof key === 'string' && !['__proto__', 'constructor', 'prototype'].includes(key));
}
function checkArrayIndex(key: string, length: number): void {
  const index = Number(key);
  check(String(index) === key && Number.isInteger(index) && index >= 0 && index < length);
}

function checkPrototype(value: object): void {
  const prototype: unknown = Object.getPrototypeOf(value);
  check(
    Array.isArray(value)
      ? prototype === Array.prototype && value.length <= 1024
      : prototype === Object.prototype || prototype === null,
  );
}

function plain(value: unknown, depth: number, budget: { bytes: number; nodes: number }): void {
  budget.nodes -= 1;
  check(depth <= 10 && budget.nodes >= 0);
  if (typeof value === 'string') {
    budget.bytes -= Buffer.byteLength(value);
    check(budget.bytes >= 0);
  } else if (value !== null && typeof value === 'object') {
    check(!types.isProxy(value));
    const array = Array.isArray(value);
    checkPrototype(value);
    for (const key of Reflect.ownKeys(value)) {
      if (array && key === 'length') {
        continue;
      }
      safeKey(key);
      if (array) {
        checkArrayIndex(key, value.length);
      }
      budget.bytes -= Buffer.byteLength(key);
      const field = Object.getOwnPropertyDescriptor(value, key);
      check(budget.bytes >= 0 && field !== undefined && field.enumerable && 'value' in field);
      plain(field.value, depth + 1, budget);
    }
    if (array) {
      check(Object.keys(value).length === value.length);
    }
  } else {
    check(isScalar(value));
  }
}

function verifyMatch(match: unknown): void {
  record(match);
  if (match.kind === 'any') {
    check(Object.keys(match).length === 1);
    return;
  }
  check(Object.keys(match).length === 2 && 'value' in match);
  if (match.kind === 'form') {
    record(match.value);
    check(
      Object.keys(match.value).length > 0 &&
        Object.values(match.value).every((value) => typeof value === 'string'),
    );
  } else {
    check(match.kind === 'json');
  }
}

function verifyResponse(response: unknown): void {
  record(response);
  check(Object.keys(response).length === 3 && 'body' in response);
  const { status, headers } = response;
  check(
    typeof status === 'number' &&
      Number.isInteger(status) &&
      status >= 200 &&
      status <= 599 &&
      (status < 300 || status >= 400) &&
      ![204, 205].includes(status),
  );
  record(headers);
  for (const [key, value] of Object.entries(headers)) {
    check(
      /^(?:content-type|retry-after|x-[a-z0-9-]+)$/iu.test(key) &&
        !/token|secret|auth|cookie|key/iu.test(key) &&
        typeof value === 'string' &&
        /^[\x20-\x7e]{1,256}$/u.test(value),
    );
  }
}

export function validateMock(value: unknown): MockDefinition {
  plain(value, 0, { bytes: 16_384, nodes: 1024 });
  record(value);
  check(Object.keys(value).length === 5);
  dependencyName(value.dependency);
  literalPath(value.path);
  check(
    typeof value.method === 'string' &&
      ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(value.method),
  );
  check(value.method !== 'GET' || value.path !== '/health');
  verifyMatch(value.match);
  verifyResponse(value.response);
  const encoded = JSON.stringify(value);
  check(Buffer.byteLength(encoded) <= 16_384);
  return JSON.parse(encoded) as MockDefinition;
}

export function routes<T>(dependency: string, apply: (definition: MockDefinition) => T) {
  dependencyName(dependency);
  function method(verb: MockDefinition['method']) {
    return (path: string) => {
      literalPath(path);
      function response(match: Match) {
        return {
          reply(status: number, body: Json, headers: Fields = {}): T {
            return apply(
              validateMock({
                dependency,
                method: verb,
                path,
                match,
                response: { status, body, headers },
              }),
            );
          },
        };
      }
      return {
        ...response({ kind: 'any' }),
        json: (value: Json) => response({ kind: 'json', value }),
        form: (value: Fields) => response({ kind: 'form', value }),
      };
    };
  }
  return {
    get: method('GET'),
    post: method('POST'),
    put: method('PUT'),
    patch: method('PATCH'),
    delete: method('DELETE'),
  };
}

export function httpMock(dependency: string) {
  return routes(dependency, (definition) => definition);
}

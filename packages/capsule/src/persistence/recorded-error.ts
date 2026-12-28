import type { CapsuleRecordedError } from '../model/recorded-error.js';

export function recordedError(error: unknown): CapsuleRecordedError {
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: 'Error', message: String(error) };
}

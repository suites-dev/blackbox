/** Only fixed diagnostic codes may cross the CLI boundary. */
export class VerificationPrecondition extends Error {
  constructor(
    readonly verdict: 'invalid' | 'blocked',
    readonly code: string,
  ) {
    super(code);
  }
}

export function requireScope(condition: unknown, code: string): asserts condition {
  if (!condition) {
    throw new VerificationPrecondition('blocked', code);
  }
}

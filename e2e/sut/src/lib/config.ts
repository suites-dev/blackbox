export function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required`);
  }
  return value;
}

export function requireExactEnvironment(name: string, expected: string): void {
  const value = requiredEnvironment(name);
  if (value !== expected) {
    throw new Error(`${name} must be ${expected}`);
  }
}

// Fixture-only allowlist. Never send a payment or credential to an arbitrary URL.
export function paymentOrigin(): string {
  const endpoint = requiredEnvironment('PAYMENT_MOCK_URL');
  if (endpoint !== 'http://payment-mock:8080' && endpoint !== 'http://bb-mock-payment:8080') {
    throw new Error('PAYMENT_MOCK_URL must identify a local Compose payment fixture');
  }
  return endpoint;
}

export function servicePort(defaultPort = 3000): number {
  const value = Number(process.env.PORT ?? defaultPort);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error('PORT must be an integer from 1 through 65535');
  }
  return value;
}

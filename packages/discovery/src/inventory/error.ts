/** Only fixed diagnostics cross the trust boundary. Never reflect a key, path or value. */
export class InfrastructureInventoryError extends Error {
  override readonly name = 'InfrastructureInventoryError';
}

export function requireInventory(valid: boolean, message: string): asserts valid {
  if (!valid) {
    throw new InfrastructureInventoryError(message);
  }
}

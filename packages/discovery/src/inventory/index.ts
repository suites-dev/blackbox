import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { discoverySkill } from '../skills.js';
import { checkRelations } from './relations.js';
import { InfrastructureInventoryError, requireInventory } from './error.js';
import type { InfrastructureInventory } from './model.js';

export type { InfrastructureInventory } from './model.js';
export { InfrastructureInventoryError } from './error.js';
export const INFRASTRUCTURE_INVENTORY_MAX_BYTES = 1024 * 1024;

const schema = JSON.parse(
  readFileSync(new URL('schemas/infrastructure.v1.json', discoverySkill.source), 'utf8'),
) as object;
const valid = new Ajv2020({ strict: true, ownProperties: true }).compile<InfrastructureInventory>(
  schema,
);

/** Validate decoded JSON. Use parseInfrastructureInventory when original bytes are available. */
export function validateInfrastructureInventory(input: unknown): InfrastructureInventory {
  requireInventory(valid(input), 'Inventory does not match the closed infrastructure v1 schema.');
  checkRelations(input);
  return input;
}

// In syntactically valid JSON, each colon outside a string denotes exactly one object member.
// JSON.parse drops overwritten members, including escaped aliases. Compare raw and decoded counts.
function memberCount(source: string): number {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    if (quoted && source[i] === '\\') {
      i++;
    } else if (source[i] === '"') {
      quoted = !quoted;
    } else if (!quoted && source[i] === ':') {
      count++;
    }
  }
  return count;
}

export function parseDiscoveryJson(source: string): unknown {
  requireInventory(
    typeof source === 'string' && Buffer.byteLength(source) <= INFRASTRUCTURE_INVENTORY_MAX_BYTES,
    'Inventory must be a JSON string of at most 1 MiB.',
  );
  let input: unknown;
  let members = 0;
  try {
    input = JSON.parse(source, (_key, value: unknown) => {
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        members += Object.keys(value).length;
      }
      return value;
    });
  } catch {
    throw new InfrastructureInventoryError('Invalid or excessively nested inventory JSON.');
  }
  requireInventory(memberCount(source) === members, 'Duplicate inventory member.');
  return input;
}

export function parseInfrastructureInventory(source: string): InfrastructureInventory {
  return validateInfrastructureInventory(parseDiscoveryJson(source));
}

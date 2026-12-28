import { randomUUID } from 'node:crypto';

import { Args, Flags } from '@oclif/core';

import { managerRequest } from '../../../ipc/client.js';
import {
  canonicalProjectDirectory,
  isFailure,
  readRecordOrNotFound,
  validateSessionId,
} from '../../../session/validation.js';
import { BlackboxCommand } from '../../cli/base-command.js';
import { EXIT_CODES } from '../../cli/exit-codes.js';
import { cliFailure } from '../../cli/failure.js';

export default class CapsuleMocks extends BlackboxCommand {
  static override summary =
    'List, use, inspect calls or reset HTTP mocks on one exact running Capsule.';
  static override args = {
    operation: Args.string({ required: true, options: ['list', 'use', 'calls', 'reset'] as const }),
    dependency: Args.string({ description: 'Dependency name declared on the system' }),
    definition: Args.string({ description: 'Named TypeScript export for use' }),
  };
  static override flags = {
    session: Flags.string({ required: true, description: 'Exact running Capsule ID' }),
    json: Flags.boolean({ default: false }),
  };

  protected async execute(): Promise<void> {
    const { args, flags } = await this.parseInput(() => this.parse(CapsuleMocks));
    const { operation, dependency, definition } = args;
    if (
      operation !== 'list' &&
      operation !== 'use' &&
      operation !== 'calls' &&
      operation !== 'reset'
    ) {
      throw cliFailure('usage', 'Unknown mock operation');
    }
    if (
      (operation !== 'list') !== Boolean(dependency) ||
      (operation === 'use') !== Boolean(definition)
    ) {
      throw cliFailure(
        'usage',
        'Expected list | use <dependency> <definition> | calls <dependency> | reset <dependency> with --session ID',
      );
    }
    const sessionId = flags.session;
    validateSessionId(sessionId);
    const projectDirectory = await canonicalProjectDirectory(process.cwd());
    const record = await readRecordOrNotFound({ projectDirectory, sessionId });
    if (isFailure(record) || record.state !== 'running') {
      throw cliFailure('capsule-not-running', 'Mock control requires an exact running Capsule', [
        'blackbox capsule ls',
      ]);
    }
    const requestId = randomUUID();
    const response = await managerRequest({
      socketPath: record.socketPath,
      request: {
        kind: 'mock-request',
        requestId,
        sessionId,
        operation,
        dependency: dependency ?? null,
        definition: definition ?? null,
      },
    });
    if (response.kind === 'manager-error-response')
      {throw cliFailure('operation-failed', response.error.message);}
    if (response.kind !== 'mock-response' || response.requestId !== requestId)
      {throw cliFailure('operation-failed', 'Unexpected Capsule mock response');}
    if (flags.json) {this.json(response.result);}
    else {this.human([JSON.stringify(response.result, null, 2)]);}
    this.finish(EXIT_CODES.success);
  }
}

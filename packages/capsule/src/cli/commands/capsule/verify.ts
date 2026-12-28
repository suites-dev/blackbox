import { Flags } from '@oclif/core';
import { executeVerification, unavailable } from '../../../verification/execute.js';
import { BlackboxCommand } from '../../cli/base-command.js';
import { VERIFICATION_EXITS } from '../../cli/exit-codes.js';

export default class Verify extends BlackboxCommand {
  static override summary =
    'Verify one reviewed HTTP subsystem in a fresh Capsule and retain cleanup evidence.';
  static override flags = {
    inventory: Flags.string({
      required: true,
      description: 'Project-relative reviewed discovery inventory JSON',
    }),
    entry: Flags.string({ required: true, description: 'Explicit standalone catalog entry' }),
    requirements: Flags.string({
      required: true,
      description: 'Project-relative operational requirements JSON',
    }),
    json: Flags.boolean({ default: false }),
  };

  protected async execute(): Promise<void> {
    const parsed = await this.parse(Verify).catch(() => null);
    const result =
      parsed === null
        ? unavailable('invalid', 'expected-inventory-entry-requirements')
        : await executeVerification({ ...parsed.flags, projectDirectory: process.cwd() });
    if (this.jsonRequested()) {
      this.json(result);
    } else {
      this.human([
        'Standalone HTTP verification ' + result.verdict,
        ...(result.sessionId ? ['Capsule ' + result.sessionId] : []),
        ...result.diagnostics,
        ...(result.artifacts ? [result.artifacts.html, result.artifacts.json] : []),
      ]);
    }
    this.finish(VERIFICATION_EXITS[result.verdict]);
  }
}

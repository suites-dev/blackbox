import { Args, Command, Flags } from '@oclif/core';
import { loadMocks } from '../loader.js';

export default class List extends Command {
  static override description = 'List named mock definitions in the current trusted project.';
  static override args = { dependency: Args.string({ required: true }) };
  static override flags = { json: Flags.boolean({ default: false }) };

  public async run(): Promise<void> {
    const { args, flags } = await this.parse(List);
    const definitions = await loadMocks({
      projectDirectory: process.cwd(),
      dependency: args.dependency,
    });
    const names = Object.keys(definitions).sort();
    this.log(
      flags.json ? JSON.stringify({ dependency: args.dependency, names }) : names.join('\n'),
    );
  }
}

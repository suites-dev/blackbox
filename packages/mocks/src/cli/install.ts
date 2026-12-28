import { Command, Flags } from '@oclif/core';
import { installRuntime } from '../install.js';

export default class Install extends Command {
  static override description = 'Install the isolated HTTP mock Docker context in this project.';
  static override flags = { json: Flags.boolean({ default: false }) };

  public async run(): Promise<void> {
    const { flags } = await this.parse(Install);
    const path = '.blackbox/mocks/runtime';
    const status = await installRuntime(process.cwd());
    this.log(flags.json ? JSON.stringify({ path, status }) : path + ' ' + status);
  }
}

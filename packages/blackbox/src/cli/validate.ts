import { Args, Command, Flags } from '@oclif/core';
import { inspectInventory, invalid, type Report } from './inspection.js';

function render(report: Report): string {
  const lines = [
    'Static discovery ' + report.status + '. Runtime unverified.',
    'Catalog comparison ' + report.catalog.status + '.',
  ];
  if (report.inventory !== null) {
    lines.push('Inventory coverage ' + report.inventory.coverage + '.');
  }
  for (const diagnostic of report.diagnostics) {
    lines.push('[' + diagnostic.code + '] ' + diagnostic.message);
  }
  return lines.join('\n');
}

export default class DiscoveryValidate extends Command {
  static override description =
    'Validate static infrastructure inventory without starting services.';
  static override args = {
    file: Args.string({ required: true, description: 'Project-relative inventory JSON file.' }),
  };
  static override flags = {
    entry: Flags.string({
      description: 'Compare services with this entry in blackbox.config.yaml.',
    }),
    json: Flags.boolean({ default: false }),
  };

  public async run(): Promise<void> {
    // Parser errors can include a user-supplied path or argument.
    const parsed = await this.parse(DiscoveryValidate).catch(() => null);
    const report =
      parsed === null
        ? invalid('usage', 'Run blackbox discovery validate FILE [--entry NAME] [--json].')
        : await inspectInventory(parsed.args.file, parsed.flags.entry);
    this.log(this.argv.includes('--json') ? JSON.stringify(report) : render(report));
    if (report.status !== 'valid') {
      this.exit(report.status === 'invalid' ? 1 : 2);
    }
  }
}

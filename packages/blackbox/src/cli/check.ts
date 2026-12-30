import { Command, Flags } from '@oclif/core';
import { folder, inputs, InputProblem, missing } from './check-input.js';
import { declaredCapabilities, describeCapabilities } from './declared-capabilities.js';
import { inspectInventory, type Report } from './inspection.js';
import { projectFile } from './project-file.js';

type Status = Report['status'];
type Inspection = Pick<Report, 'inventory' | 'status' | 'diagnostics'> & {
  entry: string;
  omittedDiagnostics: number;
};
type Entry = Inspection & { declaredCapabilities: ReturnType<typeof declaredCapabilities> };

function result(
  status: Status,
  entries: Entry[],
  diagnostics: Report['diagnostics'],
  source?: { digest: string; unmatched: number },
) {
  return {
    kind: 'infrastructure-discovery-check',
    scope: 'declared-catalog',
    runtimeVerified: false,
    repositoryCoverageVerified: false,
    status,
    catalogDigest: source ? source.digest : null,
    entries,
    unmatchedInventoryCount: source ? source.unmatched : null,
    diagnostics,
    nextStep:
      status === 'valid'
        ? 'Review the declared scope and evidence against source before any runtime assessment.'
        : 'Resolve diagnostics and rerun blackbox discovery check. Use discovery validate FILE --entry NAME for details.',
  };
}

async function inspectEntry(
  entry: string,
  source: Awaited<ReturnType<typeof inputs>>,
): Promise<Inspection> {
  if (!source.files.has(entry)) {
    return {
      entry,
      status: 'blocked',
      inventory: null,
      omittedDiagnostics: 0,
      diagnostics: [
        {
          code: 'inventory-missing',
          message: 'Provide .blackbox/discovery/<entry>.json for this entry.',
        },
      ],
    };
  }
  const report = await inspectInventory(folder + '/' + entry + '.json', entry);
  if (
    report.inventory &&
    (report.catalog.status !== 'compared' || report.catalog.digest !== source.digest)
  ) {
    throw new InputProblem(
      'catalog-changed',
      'The catalog changed during inspection. Check a stable working copy.',
    );
  }
  let status = report.status;
  if (report.diagnostics.some((item) => item.code === 'compose-unavailable')) {
    for (const file of source.entries[entry].acquisition.files) {
      try {
        await projectFile(file);
      } catch (error) {
        if (!missing(error)) {
          status = 'invalid';
        }
      }
    }
  }
  const diagnostics = report.diagnostics.slice(0, 6);
  return {
    entry,
    status,
    inventory: report.inventory,
    diagnostics,
    omittedDiagnostics: report.diagnostics.length - diagnostics.length,
  };
}

async function check() {
  try {
    const source = await inputs();
    const entries: Entry[] = [];
    for (const key of source.keys) {
      const inspection = await inspectEntry(key, source);
      entries.push({
        ...inspection,
        declaredCapabilities: declaredCapabilities(source.entries[key], inspection.status),
      });
    }
    const unmatched = [...source.files].filter((key) => !Object.hasOwn(source.entries, key)).length;
    const diagnostics = unmatched
      ? [
          {
            code: 'unmatched-inventory',
            message:
              'Review ' +
              String(unmatched) +
              ' unmatched inventory file(s). Compare filenames against blackbox catalog ls.',
          },
        ]
      : [];
    if (source.directories > 0) {
      diagnostics.push({
        code: 'nested-directory',
        message:
          'Subdirectories were not inspected (' +
          String(source.directories) +
          '). Preserve prior audits and recheck in a separate copy with only top-level inventory files.',
      });
    }
    let status: Status =
      diagnostics.length > 0 || entries.some((item) => item.status === 'blocked')
        ? 'blocked'
        : 'valid';
    if (entries.some((item) => item.status === 'invalid')) {
      status = 'invalid';
    }
    return result(status, entries, diagnostics, { digest: source.digest, unmatched });
  } catch (error) {
    const problem =
      error instanceof InputProblem
        ? error
        : new InputProblem('inspection-error', 'Check project permissions and discovery paths.');
    return result(
      problem.code === 'catalog-missing' ? 'blocked' : 'invalid',
      [],
      [{ code: problem.code, message: problem.message }],
    );
  }
}

function render(report: ReturnType<typeof result>) {
  const lines = [
    'Static discovery ' +
      report.status +
      ' for declared catalog entries only. Repository coverage and runtime unverified.',
  ];
  for (const item of report.entries) {
    lines.push(item.entry + ' — ' + item.status);
    for (const diagnostic of item.diagnostics) {
      lines.push('  [' + diagnostic.code + '] ' + diagnostic.message);
    }
    if (item.omittedDiagnostics) {
      lines.push('  ' + String(item.omittedDiagnostics) + ' further diagnostic(s) omitted.');
    }
    lines.push(describeCapabilities(item.declaredCapabilities));
    if (item.status === 'valid') {
      lines.push('  ' + item.declaredCapabilities.review);
    }
  }
  for (const diagnostic of report.diagnostics) {
    lines.push('[' + diagnostic.code + '] ' + diagnostic.message);
  }
  return [...lines, report.nextStep].join('\n');
}

export default class DiscoveryCheck extends Command {
  // Let this command reject stray positionals. Otherwise the spaced-command
  // resolver may echo them as part of an unknown command name.
  static override strict = false;
  static override description =
    'Check declared catalog entries against .blackbox/discovery/<entry>.json from the project root. Show declared capabilities without verifying activation, propagation or readiness. Static only. Exit 0 for valid, 1 for invalid input, 2 for blockers.';
  static override flags = {
    json: Flags.boolean({
      default: false,
      description: 'Print the static discovery check as JSON.',
    }),
  };

  public async run(): Promise<void> {
    const parsed = await this.parse(DiscoveryCheck).catch(() => null);
    const report =
      parsed === null || this.argv.some((arg) => arg !== '--json')
        ? result(
            'invalid',
            [],
            [{ code: 'usage', message: 'Run blackbox discovery check [--json].' }],
          )
        : await check();
    this.log(this.argv.includes('--json') ? JSON.stringify(report) : render(report));
    if (report.status !== 'valid') {
      this.exit(report.status === 'invalid' ? 1 : 2);
    }
  }
}

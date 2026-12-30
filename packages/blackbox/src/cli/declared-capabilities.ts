import type { CatalogEntry } from '@suites/blackbox-catalog';
import type { Report } from './inspection.js';

function review(entry: CatalogEntry, status: Report['status']): string {
  if (status !== 'valid') {
    return 'Resolve the entry diagnostics first.';
  }
  const keys = Object.keys(entry.participants).sort();
  const first = keys.findIndex((key) => {
    const participant = entry.participants[key];
    return participant.role !== 'dependency' && participant.activation.kind === 'unconfigured';
  });
  if (first < 0) {
    return 'Check references with blackbox catalog validate. Plan a probe and a separate signal for each required dependency.';
  }
  const action =
    entry.participants[keys[first]].runtime === 'node'
      ? 'check blackbox --help for Node instrumentation support.'
      : 'check installed adapters for its runtime.';
  return `Participant #${first + 1} (sorted by key) has no activation reference. If observation is required, ${action}`;
}

// Counts describe catalog intent only. Never load a driver or echo a project value.
export function declaredCapabilities(entry: CatalogEntry, status: Report['status']) {
  const apps = Object.values(entry.participants).filter((item) => item.role !== 'dependency');
  const drivers = Object.values(entry.drivers);
  return {
    startupCheck: 'http-status' as const,
    applicationParticipants: apps.length,
    activationReferences: apps.filter((item) => item.activation.kind === 'configured').length,
    drivers: drivers.length,
    traceContextDrivers: drivers.filter(
      (driver) => driver.propagation.kind === 'w3c-trace-context-propagation',
    ).length,
    mockDeclarations: 'mocks' in entry ? Object.keys(entry.mocks).length : 0,
    review: review(entry, status),
  };
}

export function describeCapabilities(data: ReturnType<typeof declaredCapabilities>): string {
  const coverage = `${data.activationReferences}/${data.applicationParticipants}`;
  return `  HTTP status at startup. Declared activation references for ${coverage} application participants. Drivers ${data.drivers} (${data.traceContextDrivers} declaring W3C trace context). Mock declarations ${data.mockDeclarations}.`;
}

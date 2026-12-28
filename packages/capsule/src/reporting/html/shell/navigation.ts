export const capsuleNavigationScript = `
function topbar(d) {
  const bar = n('header', 'report-topbar');
  add(
    bar,
    icon('box'),
    n('span', '', 'Experiments'),
    icon('chevron'),
    n('strong', '', d.session.title),
  );
  if (d.lifecycle.kind === 'running') {
    const signal = n('span', 'live-signal');
    signal.setAttribute('role', 'status');
    signal.setAttribute('aria-atomic', 'true');
    const dot = n('span', 'live-signal-dot');
    dot.setAttribute('aria-hidden', 'true');
    add(signal, dot, n('span', '', 'Capsule running'));
    add(bar, signal);
  } else add(bar, badge('Capsule · ' + d.lifecycle.kind));
  return bar;
}
function reportNav(d) {
  const rail = n('nav', 'report-rail');
  rail.setAttribute('aria-label', 'Report sections');
  const brand = n('div', 'report-brand');
  add(brand, icon('box'), n('strong', '', 'blackbox'));
  const project = n('div', 'project-box');
  add(project, icon('stack'), n('span', '', d.session.system));
  add(
    rail,
    brand,
    project,
    p('Experiment', 'rail-label'),
    navLink('overview', 'Overview', null, 'grid'),
    navLink('activities', 'Activities', d.activities.length, 'terminal'),
    navLink('session-observations', 'No known cause',
      d.observations.kind === 'collector-session-found'
        ? d.observations.traces.sessionOnly.length : 0, 'branch'),
    navLink('timeline', 'Startup timeline', d.progress.length, 'clock'),
    navLink('resources', 'Resources', d.resources.containers.length, 'stack'),
    d.mocks && navLink('mocks', 'HTTP mocks', d.mocks.dependencies.length, 'stack'),
    p('Specification', 'rail-label'),
    navLink('manifest', 'Manifest', null, 'file'),
    navLink('clauses', 'Clauses', null, 'shield'),
    p('Operational report · no assurance verdict', 'rail-footer'),
  );
  return rail;
}
`;

export const capsuleMocksScript = `
function mockEvent(event) {
  switch (event.kind) {
    case 'configured': return ['Configured', event.definition, 'neutral'];
    case 'reset': return ['Reset', 'Cleared live rules and calls', 'neutral'];
    case 'unavailable': return ['Unavailable', 'Could not read the mock journal', 'warn'];
    case 'interaction':
      return [
        event.matched ? 'Matched' : 'Mismatch',
        '#' + event.sequence + ' · ' + event.method + ' ' + event.path + ' → ' + event.status,
        event.matched ? 'neutral' : 'warn'
      ];
  }
}
function mockHistory(d) {
  if (!d.mocks) return null;
  const section = n('section', 'section');
  section.id = 'mocks';
  add(section, title('DEPENDENCIES', 'HTTP mocks',
    'Rule matches and responses are observations. They do not verify application behavior.'));
  if (d.mocks.omittedDependencies) add(section, p(d.mocks.omittedDependencies + ' mock dependencies omitted', 'muted'));
  for (const mock of d.mocks.dependencies) {
    const card = n('div', 'panel resource-column');
    add(card, n('h3', '', mock.dependency), p(mock.total + ' calls observed · ' +
      mock.sinceReset + ' since reset · ' + mock.omittedCalls + ' calls omitted · ' +
      mock.omittedEvents + ' history entries evicted', 'muted'));
    for (const event of mock.events) {
      const [label, detail, tone] = mockEvent(event);
      add(card, add(n('div', 'span-row'), badge(label, tone), n('span', 'span-summary', detail)));
    }
    add(section, card);
  }
  return section;
}
`;

import type { SkillDefinition, SkillModule } from '@suites/blackbox-skills';

export const mocksSkill = {
  name: 'mocks',
  source: new URL('../skills/mocks/', import.meta.url),
  dependencies: [],
  integrations: [],
} as const satisfies SkillDefinition;

export const skillModule = {
  apiVersion: 1,
  packageName: '@suites/blackbox-mocks',
  packageRoot: new URL('../', import.meta.url),
  skills: [mocksSkill],
} as const satisfies SkillModule;

declare module '@suites/blackbox-skills' {
  interface SkillRegistry {
    readonly mocks: typeof mocksSkill;
  }
}

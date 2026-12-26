// Release order: a journey step that the oldest supported app would get as a fallback, even with
// every downgrade, fails validation unless supported.json accepts it. See "Release order" in
// docs/design/Component versions.md; every host in this repository checks the same.
import { readFileSync } from 'node:fs';
import { unreachable } from '@journey-atlas/engine';
import type { Compiled } from '@journey-atlas/engine';

export interface Supported {
  platforms: Record<string, { oldest: string; components: string[] }>;
  /** Steps whose fallback is accepted, as "J-014.confirm-details", with why. */
  accepted?: Record<string, string>;
}

export const readSupported = (path: string): Supported => JSON.parse(readFileSync(path, 'utf8')) as Supported;

/** One error per step and platform the oldest supported app cannot draw, unless accepted. */
export function releaseOrder(compiled: Compiled, supported: Supported): string[] {
  const errors: string[] = [];
  for (const [platform, app] of Object.entries(supported.platforms).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (const step of unreachable(compiled, platform, app.components)) {
      if (supported.accepted?.[`${step.journey}.${step.state}`] !== undefined) continue;
      errors.push(`${step.journey}${step.candidate ? ' candidate' : ''} ${step.state} on ${platform}: the oldest supported app (${app.oldest}) cannot draw ${step.components.join(', ')}, `
        + 'even with a downgrade; wait for the apps, or accept the fallback in supported.json');
    }
  }
  return errors;
}

// The gallery page: token swatches, every component, and the steps of J-014.
import '../src/index.ts';
import type { ActionDetail } from '../src/index.ts';
import tokens from '../../tokens/tokens.json' with { type: 'json' };

type Leaf = { $type: string; $value: unknown; $description?: string };
type Group = { [key: string]: Group | Leaf | string };

function leaves(group: Group, prefix: string[] = []): [string, Leaf][] {
  return Object.entries(group).flatMap(([key, value]): [string, Leaf][] => {
    if (key.startsWith('$') || typeof value === 'string') return [];
    if ('$value' in value) return [[[...prefix, key].join('-'), value as Leaf]];
    return leaves(value as Group, [...prefix, key]);
  });
}

// Color swatches: each theme's colors, shown in that theme.
const swatches = document.querySelector<HTMLElement>('#swatches')!;
for (const [theme, group] of Object.entries(tokens.themes as Record<string, Group>)) {
  const panel = document.createElement('div');
  panel.className = 'swatch-panel';
  panel.dataset.theme = theme;
  panel.innerHTML = `<h3>${theme}</h3>`;
  for (const [name, leaf] of leaves(group)) {
    const row = document.createElement('div');
    row.className = 'swatch';
    row.innerHTML = `<span class="chip" style="background: var(--ds-${name})"></span><code>--ds-${name}</code><span class="muted">${leaf.$value}</span>`;
    panel.append(row);
  }
  swatches.append(panel);
}

// Other tokens: spacing as bars, everything else as values.
const scale = document.querySelector<HTMLElement>('#scale')!;
for (const [name, leaf] of leaves(tokens.base as unknown as Group)) {
  const row = document.createElement('div');
  row.className = 'token';
  const bar = name.startsWith('space-') ? `<span class="bar" style="width: var(--ds-${name})"></span>` : '';
  const value = Array.isArray(leaf.$value) ? leaf.$value.join(', ') : String(leaf.$value);
  row.innerHTML = `<code>--ds-${name}</code><span class="muted">${value}</span>${bar}`;
  scale.append(row);
}

// Theme switch: system, light or dark, for the whole page.
for (const input of document.querySelectorAll<HTMLInputElement>('input[name="theme"]')) {
  input.addEventListener('change', () => {
    if (input.value === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = input.value;
  });
}

// Every ds-action lands in the log, with the values a form attached.
const log = document.querySelector<HTMLOListElement>('#log')!;
document.addEventListener('ds-action', (e: CustomEvent<ActionDetail>) => {
  const item = document.createElement('li');
  item.textContent = JSON.stringify(e.detail);
  log.prepend(item);
  while (log.children.length > 8) log.lastElementChild!.remove();
});

// Sample values, so the review step and line items show something.
const lines = document.querySelector('#j014-lines') as HTMLElementTagNameMap['ds-line-items'] | null;
if (lines) lines.value = [{ description: 'Design work, November', amount: 12500 }];

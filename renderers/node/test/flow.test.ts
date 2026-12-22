import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowChart } from '../src/flow.ts';
import type { FlowOptions } from '../src/flow.ts';
import type { JourneyDefinition } from '../src/index.ts';

const DEF: JourneyDefinition = {
  id: 'F-1',
  version: 1,
  locales: ['en'],
  stages: [{ id: 'main', states: ['ask', 'check'] }],
  machine: {
    initial: 'ask',
    anyState: { timeout: { after: 'P1D', target: 'gone' } },
    states: {
      ask: {
        view: { component: 'Form@3' },
        on: { send: { target: 'check', guard: 'filled', invoke: 'api.send', onError: 'oops' }, again: { target: 'ask' } },
        load: 'data.fetch',
        onLoadError: 'oops',
      },
      check: { always: [{ target: 'done', guard: 'ok' }, { target: 'ask' }] },
      oops: { view: { component: 'Notice@1' }, on: { retry: { target: 'ask' } } },
      done: { type: 'final', outcome: 'success' },
      gone: { type: 'final', outcome: 'abandoned' },
      '<b>': { type: 'final', outcome: 'x' },
    },
  },
};

const OPTIONS: FlowOptions = {
  href: (state) => `/states/${encodeURIComponent(state)}`,
  title: 'Flow of F-1',
  description: 'Every state.',
  words: { otherwise: 'otherwise', onError: 'on error', onLoadError: 'if loading fails' },
};

const count = (svg: string, part: string) => svg.split(part).length - 1;

test('every state is a link with its kind, inside its stage', () => {
  const svg = flowChart(DEF, OPTIONS);
  assert.match(svg, /^<svg class="flow-chart" xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+" width="\d+" height="\d+" role="group" aria-labelledby="atlas-flow-title atlas-flow-desc">/);
  assert.ok(svg.includes('<title id="atlas-flow-title">Flow of F-1</title>'));
  assert.ok(svg.includes('<desc id="atlas-flow-desc">Every state.</desc>'));
  assert.equal(count(svg, '<a href='), 6);
  assert.ok(svg.includes('<a href="/states/ask" class="flow-node" data-kind="step" aria-label="ask, Form">'));
  assert.ok(svg.includes('<a href="/states/check" class="flow-node" data-kind="decision" aria-label="check"><polygon'));
  assert.ok(svg.includes('<a href="/states/done" class="flow-node" data-kind="final" aria-label="done, success">'));
  assert.equal(count(svg, 'class="flow-inner"'), 3);
  // Names are escaped, in the link and the text.
  assert.ok(svg.includes('<a href="/states/%3Cb%3E" class="flow-node" data-kind="final" aria-label="&lt;b&gt;, x">'));
  assert.ok(!svg.includes('<b>'));
  assert.equal(count(svg, '<g class="flow-stage">'), 1);
  assert.ok(svg.includes('>main</text></g>'));
  assert.equal(count(svg, '<circle class="flow-start"'), 1);
});

test('edges show events, guards, side effects, decisions and errors, but not anyState', () => {
  const svg = flowChart(DEF, OPTIONS);
  const edges = [...svg.matchAll(/<g class="flow-edge" data-kind="(\w+)">(.*?)<\/g>/g)].map((m) => [m[1], [...m[2]!.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((t) => t[1])]);
  assert.deepEqual(
    edges.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    [
      ['decision', ['[ok]']],
      ['decision', ['otherwise']],
      ['error', ['if loading fails']],
      ['error', ['send: on error']],
      ['event', ['again']],
      ['event', ['retry']],
      ['event', ['send [filled]', '(api.send)']],
      ['event', []],
    ],
  );
  assert.ok(!svg.includes('timeout'));
  assert.equal(count(svg, 'marker-end="url(#atlas-flow-arrow-error)"'), 2);
  // A state's transition to itself is a loop on its side.
  assert.match(svg, /<g class="flow-edge" data-kind="event"><path d="M[\d.]+,[\d.]+ C[^"]*" marker-end="url\(#atlas-flow-arrow\)"><\/path><rect class="flow-label-bg"[^>]*><\/rect><text[^>]*>again<\/text><\/g>/);
});

test('the same journey gives the same chart', () => {
  assert.equal(flowChart(DEF, OPTIONS), flowChart(structuredClone(DEF), OPTIONS));
});

test('a journey without stages or a known initial state still draws', () => {
  const def: JourneyDefinition = { id: 'F-2', version: 1, locales: ['en'], machine: { initial: 'missing', states: { only: { type: 'final' } } } };
  const svg = flowChart(def, OPTIONS);
  assert.equal(count(svg, '<a href='), 1);
  assert.ok(!svg.includes('flow-stage') && !svg.includes('flow-start'));
});

test('a call state is a node with the journey it calls, and an edge for each outcome', () => {
  const call = { journey: 'F-2', on: { success: { target: 'done' }, abandoned: { target: 'ask' } }, onError: 'oops' };
  const svg = flowChart({ ...DEF, machine: { ...DEF.machine, states: { ...DEF.machine.states, check: { call } } } }, OPTIONS);
  assert.ok(svg.includes('<a href="/states/check" class="flow-node" data-kind="call" aria-label="check, F-2"><rect'));
  for (const label of ['success', 'abandoned', 'on error']) assert.ok(svg.includes(`>${label}</text>`), label);
  assert.equal(count(svg, 'marker-end="url(#atlas-flow-arrow-error)"'), 3);
});

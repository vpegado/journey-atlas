// Records the README's demo: identifying with BankID (J-015), which goes on to the mailbox (J-018),
// where a message is read and a reply is sent. It drives headless Chromium over the DevTools
// protocol, clicking and typing as a person would, and makes docs/demo/demo.gif with ffmpeg.
//
//   node docs/demo/record.mjs [http://localhost:4000]
//
// Needs the Node engine and the web host running (`npm run dev` in hosts/node and hosts/web),
// and `chromium` and `ffmpeg` on the PATH.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:4000';
const out = new URL('demo.gif', import.meta.url).pathname;
const frames = mkdtempSync(join(tmpdir(), 'atlas-demo-'));
const [width, height] = [1200, 760];
const port = 9336;

const chrome = spawn('chromium', ['--headless=new', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${port}`, `--window-size=${width},${height}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) {
  await sleep(200);
  try {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
}
if (!ws) throw new Error('chromium did not start');
await new Promise((r) => ws.addEventListener('open', r));

let next = 0;
const pending = new Map();
const shots = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  } else if (m.method === 'Page.screencastFrame') {
    shots.push({ data: m.params.data, at: m.params.metadata.timestamp });
    send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
  }
});
const send = (method, params = {}) => new Promise((r) => { const id = ++next; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const run = async (expr) => {
  const answer = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (answer.result.exceptionDetails) throw new Error(`${expr}: ${answer.result.exceptionDetails.exception?.description}`);
  return answer.result.result?.value;
};
// Waits until an expression is true, such as a step having been drawn.
const until = async (expr, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await run(`!!(${expr})`)) return;
  throw new Error(`timed out waiting for ${expr}`);
};
const state = (name) => `document.querySelector('[data-state="${name}"]')`;
const press = (selector) => run(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  (el.shadowRoot?.querySelector('button') ?? el).click();
})()`);
// Types a field's text a few characters at a time, so it reads as typing.
const type = async (name, text) => {
  const control = `document.querySelector('ds-text-field[name="${name}"]').shadowRoot.querySelector('input, textarea')`;
  await run(`${control}.focus()`);
  for (let i = 1; i <= text.length; i += 3) {
    await run(`(() => { const c = ${control}; c.value = ${JSON.stringify(text)}.slice(0, ${i}); c.dispatchEvent(new Event('input', { bubbles: true, composed: true })); })()`);
    await sleep(40);
  }
  await run(`(() => { const c = ${control}; c.value = ${JSON.stringify(text)}; c.dispatchEvent(new Event('input', { bubbles: true, composed: true })); })()`);
};

await send('Network.enable');
await send('Network.setExtraHTTPHeaders', { headers: { 'Accept-Language': 'en' } });
await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: base });
await until(`document.querySelector('form[action$="/J-015/instances"]')`);
await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
await sleep(1500);

// J-015: identify with BankID on another device; the simulated order completes on its third check.
await run(`document.querySelector('form[action$="/J-015/instances"] button').click()`);
await until(state('choose-device'));
await sleep(1800);
await press('ds-button[action="other-device"]');
await until(state('waiting-qr'));
// Identified, J-015 goes on to the mailbox, J-018, and the browser follows.
await until(state('inbox'), 20000);
await sleep(2500);

// J-018: read a message, then reply to it.
await run(`document.querySelector('ds-item-list').shadowRoot.querySelector('button').click()`);
await until(state('reading'));
await sleep(3000);
await press('ds-button[action="compose"]');
// Writing a message is a journey of its own, J-019, which the mailbox calls.
await until(state('writing'));
await sleep(1000);
await type('mail.draft.to', 'ada.lind@example.com');
await type('mail.draft.subject', 'Re: Lunch on Friday?');
await type('mail.draft.body', 'Hi Ada,\n\nFriday works. See you at twelve.\n\nKim');
await sleep(1000);
await press('ds-button[action="send"]');
await until(state('sent'));
await sleep(3500);
await send('Page.stopScreencast');
ws.close();
chrome.kill();

// Each frame shows until the next one, at most 4 seconds.
const list = [];
shots.forEach((shot, i) => {
  const file = join(frames, `${String(i).padStart(5, '0')}.png`);
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  const duration = i + 1 < shots.length ? Math.min(shots[i + 1].at - shot.at, 4) : 2;
  list.push(`file '${file}'`, `duration ${Math.max(duration, 0.04).toFixed(3)}`);
});
list.push(`file '${join(frames, `${String(shots.length - 1).padStart(5, '0')}.png`)}'`);
writeFileSync(join(frames, 'frames.txt'), list.join('\n') + '\n');
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(frames, 'frames.txt'),
  '-vf', 'fps=12,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
  '-loop', '0', out,
]);
rmSync(frames, { recursive: true });
console.log(`${shots.length} frames → ${out}`);

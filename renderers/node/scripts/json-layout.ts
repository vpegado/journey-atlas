// Checks or writes the canonical JSON layout of the given files: see src/json-layout.ts.
//   node scripts/json-layout.ts --check <file>...   fails, naming them, when any file is not in it
//   node scripts/json-layout.ts --write <file>...   rewrites the files that are not
import { readFileSync, writeFileSync } from 'node:fs';
import { formatJson } from '../src/json-layout.ts';

const [mode, ...files] = process.argv.slice(2);
if ((mode !== '--check' && mode !== '--write') || files.length === 0) {
  console.error('usage: node scripts/json-layout.ts --check|--write <file>...');
  process.exit(2);
}
const off: string[] = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const formatted = formatJson(JSON.parse(text));
  if (formatted === text) continue;
  off.push(file);
  if (mode === '--write') writeFileSync(file, formatted);
}
if (mode === '--check' && off.length > 0) {
  console.error(`Not in the canonical JSON layout; run node renderers/node/scripts/json-layout.ts --write on them:\n${off.map((f) => `  ${f}`).join('\n')}`);
  process.exit(1);
}
console.log(mode === '--write' ? `${off.length} of ${files.length} files rewritten` : `${files.length} files in the canonical layout`);

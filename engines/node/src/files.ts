// Helpers for hosts that keep journeys, component schemas and copy in files. The engine itself
// takes values, so a host can as well read them from a database, a CMS or a package.
import { appendFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { SourceFile } from './authoring.ts';
import type { CopyCatalog } from './copy.ts';
import type { JourneySource } from './index.ts';
import type { AnalyticsEvent, Json } from './types.ts';

const jsonFiles = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(dir, f));

const readJson = (file: string): Json => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Json;
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
};

/** Every `*.json` journey file in the folders, in name order, each with its path as its source. */
export function readJourneyDirs(dirs: string[]): JourneySource[] {
  return dirs.flatMap(jsonFiles).map((file) => ({ source: file, definition: readJson(file) }));
}

/**
 * The journey files in the folders, in name order, each as its text and its path relative to base,
 * such as the repository's root: for the journey editor's `journeySources`.
 */
export function readJourneySources(dirs: string[], base: string): SourceFile[] {
  return readSources(dirs.flatMap(jsonFiles), base);
}

/** Files' text, each with its path relative to base: for the journey editor's `copySources`. */
export function readSources(files: string[], base: string): SourceFile[] {
  return files.map((file) => ({ path: relative(base, file).split('\\').join('/'), text: readFileSync(file, 'utf8') }));
}

/** Every `*.json` file in a folder, in name order: for component schemas. */
export function readJsonDir(dir: string): Json[] {
  return jsonFiles(dir).map(readJson);
}

/** Copy catalog files, in the order given, which is the order they are merged in. */
export function readCopyFiles(files: string[]): CopyCatalog[] {
  return files.map((file) => readJson(file) as unknown as CopyCatalog);
}

/** The JSON objects in newline-delimited JSON files, such as analytics logs; missing files are skipped. */
export function readNdjson(files: string[]): unknown[] {
  const out: unknown[] = [];
  for (const file of files) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // A line that is not JSON: skipped.
      }
    }
  }
  return out;
}

/**
 * An analytics sink that appends one JSON line per event to a file, or to stdout for "-". The file
 * is opened once; each event is still one unbuffered write, so a crash loses none that were sent.
 */
export function ndjsonSink(target: string): (event: AnalyticsEvent) => void {
  if (target === '-') return (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
  mkdirSync(dirname(target), { recursive: true });
  appendFileSync(target, '');
  const fd = openSync(target, 'a');
  return (event) => writeSync(fd, `${JSON.stringify(event)}\n`);
}

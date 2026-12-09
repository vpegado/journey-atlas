// Reads analytics logs: one JSON event per line, as the engines write them (engines/README.md).
import { readFileSync } from 'node:fs';

export interface AnalyticsEvent {
  journey: string;
  journeyVersion: number;
  instance: string;
  event: string;
  from: string | null;
  to: string;
  outcome: string | null;
  channel: string;
  at: string;
}

/** Events from every file, in order; lines that are not events are counted and skipped. */
export function readEvents(files: string[]): { events: AnalyticsEvent[]; skipped: number } {
  const events: AnalyticsEvent[] = [];
  let skipped = 0;
  for (const file of files) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as AnalyticsEvent;
        if (typeof e.journey === 'string' && typeof e.instance === 'string' && typeof e.event === 'string' && typeof e.to === 'string' && !Number.isNaN(Date.parse(e.at))) {
          events.push(e);
        } else skipped++;
      } catch {
        skipped++;
      }
    }
  }
  return { events, skipped };
}

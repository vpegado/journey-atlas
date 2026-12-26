// Gradual release: which version of a journey a new instance starts on, while a candidate is loaded
// beside the current one. Every engine chooses alike; see "Gradual release" in engines/README.md.
import { createHash } from 'node:crypto';

/** Shares are stored in hundredths of a percent, so they compare as whole numbers. */
export const WHOLE = 10_000;

/** A share in percent as it is stored. Throws when it is not from 0 to 100 with at most two decimals. */
export function storedShare(percent: unknown): number {
  const share = typeof percent === 'number' ? Math.round(percent * 100) : NaN;
  if (!(share >= 0 && share <= WHOLE) || Math.abs((percent as number) * 100 - share) > 1e-6) {
    throw new TypeError('a share is a percentage from 0 to 100, with at most two decimals');
  }
  return share;
}

/**
 * Whether a key is among the share of keys that start on a journey's candidate. A key keeps its
 * place while the share changes, so raising it only adds keys; another candidate places them anew.
 */
export function takesCandidate(journey: string, version: number, key: string, share: number): boolean {
  const place = createHash('sha256').update(`${journey}@${version}:${key}`).digest().readUInt32BE(0) % WHOLE;
  return place < share;
}

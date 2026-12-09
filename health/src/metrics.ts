// The metric catalogue: every metric a journey's `health` block can name, what it measures, and
// which direction is better. A journey's thresholds are checked against the direction here.

export type Dimension = 'effectiveness' | 'efficiency' | 'satisfaction' | 'coverage' | 'inclusion';
export const DIMENSIONS: Dimension[] = ['effectiveness', 'efficiency', 'satisfaction', 'coverage', 'inclusion'];

export interface Metric {
  dimension: Dimension;
  better: 'higher' | 'lower';
  unit: string;
  description: string;
  /** Where the data comes from; null when nothing collects it yet. */
  source: 'analytics' | 'tests' | null;
}

export const METRICS: Record<string, Metric> = {
  success_rate: {
    dimension: 'effectiveness',
    better: 'higher',
    unit: 'share',
    description: 'Of the instances started in the period that reached a final state, the share whose outcome is success. Instances still in progress are left out.',
    source: 'analytics',
  },
  median_minutes_to_final: {
    dimension: 'efficiency',
    better: 'lower',
    unit: 'minutes',
    description: 'Median time from start to a final state with outcome success, for the instances started in the period. Abandoned instances are left out, because their time is the timeout.',
    source: 'analytics',
  },
  task_csat: {
    dimension: 'satisfaction',
    better: 'higher',
    unit: 'score 1–5',
    description: 'Mean task-level satisfaction score from a survey at the end of the journey.',
    source: null,
  },
  transitions_tested: {
    dimension: 'coverage',
    better: 'higher',
    unit: 'share',
    description: "The share of the journey's transitions, counted as (state, event, state it rests in), that the test runs' analytics show happening.",
    source: 'tests',
  },
  max_completion_gap_between_groups: {
    dimension: 'inclusion',
    better: 'lower',
    unit: 'share',
    description: 'The largest difference in success rate between user groups, such as screen-reader users and others.',
    source: null,
  },
};

export type Rating = 'green' | 'amber' | 'red';

export function rate(value: number, metric: Metric, green: number, amber: number): Rating {
  if (metric.better === 'higher') return value >= green ? 'green' : value >= amber ? 'amber' : 'red';
  return value <= green ? 'green' : value <= amber ? 'amber' : 'red';
}

export interface Threshold {
  metric: string;
  green: number;
  amber: number;
}

/** Checks a journey's health block: known metrics, in the right dimension, with thresholds in order. */
export function checkHealth(health: unknown, at: string): { thresholds: Partial<Record<Dimension, Threshold>>; errors: string[] } {
  const errors: string[] = [];
  const thresholds: Partial<Record<Dimension, Threshold>> = {};
  if (typeof health !== 'object' || health === null || Array.isArray(health)) {
    return { thresholds, errors: [`${at}: no health block`] };
  }
  for (const [dimension, raw] of Object.entries(health)) {
    const where = `${at}.${dimension}`;
    if (!(DIMENSIONS as string[]).includes(dimension)) {
      errors.push(`${where}: not a health dimension; use ${DIMENSIONS.join(', ')}`);
      continue;
    }
    const t = raw as Partial<Threshold>;
    const metric = typeof t.metric === 'string' ? METRICS[t.metric] : undefined;
    if (!metric) {
      errors.push(`${where}.metric: "${t.metric}" is not in the metric catalogue`);
      continue;
    }
    if (metric.dimension !== dimension) {
      errors.push(`${where}.metric: ${t.metric} measures ${metric.dimension}, not ${dimension}`);
      continue;
    }
    if (typeof t.green !== 'number' || typeof t.amber !== 'number') {
      errors.push(`${where}: green and amber must be numbers`);
      continue;
    }
    const ordered = metric.better === 'higher' ? t.green >= t.amber : t.green <= t.amber;
    if (!ordered) {
      errors.push(`${where}: ${metric.better} is better for ${t.metric}, so green must be ${metric.better === 'higher' ? 'at least' : 'at most'} amber`);
      continue;
    }
    thresholds[dimension as Dimension] = { metric: t.metric!, green: t.green, amber: t.amber };
  }
  for (const dimension of DIMENSIONS) if (!(dimension in health)) errors.push(`${at}: no threshold for ${dimension}`);
  return { thresholds, errors };
}

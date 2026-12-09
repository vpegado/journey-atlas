# Journey health

Rates every journey against the thresholds in its `health` block, as [Measurement](../docs/design/Operating%20model.md#measurement) in the Operating model describes: five dimensions, each green, amber or red, and an overall rating that is the worst of them, so one weak area cannot hide behind strong ones.

[Back to Overview](../docs/design/Overview.md)

```sh
cd health
npm install
npm run coverage   # runs the conformance suite and the renderer's end-to-end test, keeping their analytics
npm run health     # the report, for the last 28 days of the Node engine's analytics
npm run health -- --analytics path/to/analytics.ndjson --days 7 --min-sample 1
npm run health -- --json --fail-on-red   # for CI
npm test
```

| Dimension | Metric | Better | Computed from |
| --- | --- | --- | --- |
| Effectiveness | `success_rate` | Higher | Usage analytics: of the instances started in the period that reached a final state, the share whose outcome is `success`. Instances still in progress are left out. |
| Efficiency | `median_minutes_to_final` | Lower | Usage analytics: the median time from start to a `success` outcome. Abandoned instances are left out, because their time is the timeout. |
| Satisfaction | `task_csat` | Higher | Nothing collects it yet, so it shows as no data. |
| Coverage | `transitions_tested` | Higher | Test analytics: the share of the journey's transitions that the tests make, each counted as state, event and the state the instance rests in. Decision states are followed to where they lead. |
| Inclusion | `max_completion_gap_between_groups` | Lower | Nothing collects it yet: the analytics carry no user groups, such as screen-reader users. That data needs consent to collect. |

The catalogue in [`src/metrics.ts`](src/metrics.ts) defines each metric and which direction is better. A journey's `health` block is checked against it: an unknown metric, a metric in the wrong dimension, or thresholds in the wrong order (green below amber for a higher-is-better metric) are errors, and the command exits with 2.

**Rules**

- **Too few.** Effectiveness and efficiency are rated only when at least `--min-sample` instances (default 20) finished in the period. With fewer, the value is shown but not rated.
- **Overall.** The worst of the dimensions that could be rated. The report says how many of the five that was.
- **Versions.** Usage counts every version of a journey; coverage counts only the version in the journey file, because older versions may have other transitions.
- **Channels.** Each journey's usage is also split by the channel that started it. The web renderer sends `Journey-Channel: web`; instances started without the header count as `unknown`.
- **Exit codes.** 0, or 1 with `--fail-on-red` when any journey is red overall, or 2 when a health block has errors.

The engines write usage analytics as they run: by default `engines/<engine>/data/analytics.ndjson`. `conformance/run.sh` and the renderer's end-to-end test append theirs to the file named in `ANALYTICS_OUT`, which is how `npm run coverage` collects test analytics into `coverage.ndjson`.

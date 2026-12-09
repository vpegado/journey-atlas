# Journey Atlas: Design Document

Dec 8, 2026 · @Victor Pegado

## Summary

Journey Atlas is a framework for journey portfolio management: it treats the product as a managed collection of user journeys, each owned, versioned and measured over its whole life. Product, UX and development work from one shared journey record instead of separate maps, specs and tickets.

Journeys are channel agnostic. Each journey is a state machine whose steps are composed from the design system's components, with copy referenced by key for localization. At runtime, journeys are served as JSON hypermedia inspired by HATEOAS, and each channel renders the same steps from the same design system, which keeps journeys coherent with each other and across channels.

This document is a draft for review, in four parts:

- **Overview** (this part): the problem, goals, version one scope, the comparison with feature-driven development, risks and open questions.
- [Operating model](Operating%20model.md): concepts, the journey record, governance, organisation, rituals, measurement, inclusion, adoption and rollout.
- [Architecture](Architecture.md): the state machine, design system and schemas, authoring, copy, hypermedia runtime, runtime engine and channel renderers.
- [Reference](Reference.md): a fully annotated example journey, alternatives considered and all sources.

## Problem

Journey maps are made once and then go stale. They are drawn for a project, presented, and filed, while the product keeps changing underneath them.

Each discipline also holds its own partial view:

- **Product** sees features, roadmap items and business metrics.
- **UX** sees maps, research findings and design files.
- **Development** sees tickets, services and tests.

Nothing ties these together, so no one can answer simple questions with confidence: which journeys does this release touch, who owns onboarding end to end, is checkout getting better or worse, and which journeys have no tests or telemetry at all.

## Goals and non-goals

**Goals**

1. Every user journey that matters has one living record, one accountable owner and a current health score.
2. Product, UX and development plan, build and review work against the same journeys.
3. Changes to a journey are versioned, so anyone can see how it evolved and why.
4. Investment decisions are made at portfolio level: which journeys to grow, fix, hold or retire.
5. Journeys feel like one product, across each other and across channels, because every step is built from one common design system.

**Non-goals**

- Replacing existing tools for design, backlog or analytics. Journey Atlas links to them.
- Mapping every possible path. Only journeys that matter to users or the business are tracked.
- Marketing or campaign journey orchestration. The scope is the in-product experience.

## Version one scope

This document describes the target picture, not the first release. Version one is the pilot: levels 1 and 2 for three to five journeys, and levels 3 and 4 for one golden journey on the web. Everything marked Later waits until the pilot's exit criteria are met.

| Area | Version one | Later | Optional |
| --- | --- | --- | --- |
| Journey records | Template, owners, tiers for the pilot journeys | Atlas view dashboard across the portfolio |  |
| Health score | Effectiveness, efficiency and coverage from existing analytics | Satisfaction surveys; inclusion split by user group |  |
| Rituals | Check-ins and impact checks | Quarterly portfolio review, pattern impact checks |  |
| State machine | States, transitions, named guards, final states | Any-state timeouts, `invoke` with retries |  |
| Component schemas | Only the components the platform pilot journey uses | The full design system library |  |
| Authoring | JSON in a repository, validated against the schemas in the editor and CI; state machines drawn in a visual editor | The composer, with channel previews and review flow |  |
| Copy and localization | Copy keys, catalog as a file, two locales, `Accept-Language` | Channel variants, translation workflow, readability checks | Easy-to-read variants, sign language and audio |
| Hypermedia runtime | Own media type with state, view, context, actions, links and `ETag` | Prefetch hints, response caching per locale |  |
| Runtime engine | Interpreter on one stack, state in a database | Durable execution platform for timers and retries |  |
| Web renderer | Lit components and htmx for the pilot journey |  |  |
| iOS and Android renderers |  | Native shells and component registries | Kotlin or Compose Multiplatform |
| Version negotiation |  | Needed once native apps run journeys |  |
| Testing | Generated path tests, accessibility tests for pilot components | Contract tests across three channels |  |
| Analytics | One event per transition | Split by channel and user group |  |
| Inclusion | EN 301 549 and WCAG 2.2 AA for pilot components | Human-assisted channel, inclusive research panels |  |
| Exceptions | Logged in the journey record | Exception reporting in the atlas view |  |
| Offline use |  |  | Read-only cached step on native |

**Rule for scope changes.** An item moves into version one only when a pilot journey needs it and the journey trio can name the problem it solves.

## Comparison with feature-driven development

Journey Atlas changes what the organisation optimises for: whole user outcomes instead of shipped features. That shift drives both the gains and the costs.

**Gains**

- **Coherence by construction.** Journeys can only be built from schema-valid components, so inconsistency is prevented rather than caught in review.
- **Outcome focus.** Success means users reaching the goal. Breakage across teams shows up in journey health instead of going unnoticed.
- **Faster change once the platform exists.** Flow, copy and translation changes ship from the server without app releases.
- **Designed edge cases.** Errors, retries and exits are explicit states, so fewer surface in production.
- **Shared language.** Product, UX and engineering discuss the same journeys, states and components.
- **Precise impact analysis.** The effect of changing a pattern is a query, not a meeting.

**Costs**

- **Upfront investment.** Component schemas, the copy catalog, the interpreter and channel renderers must exist before journeys run on the platform.
- **Less local freedom.** Teams cannot build one-off screens when a pattern is missing, which makes the design system team a dependency for everyone.
- **New skills.** State machine thinking, schema design, content design with copy keys and hypermedia clients are uncommon skills.
- **Harder visual innovation.** Server-driven UI suits standardised flows such as forms, checkout and onboarding. Highly custom, interactive experiences need rich components with their own internal logic.
- **Matrix ownership.** Journey owners can cut across teams that own code and services. Owning each journey inside one stream-aligned team, as in Team Topologies, avoids the matrix.
- **Platform risk.** The interpreter, renderers and composer become critical infrastructure; a renderer bug affects every journey on that channel.

**How roles change**

| Role | Feature-driven | Journey-driven |
| --- | --- | --- |
| Product manager | Owns a feature backlog | Owns journey outcomes and a portfolio |
| Designer | Designs screens per feature | Composes steps from patterns and grows the design system |
| Content designer | Often brought in late | Owns copy keys from the start |
| App engineer | Builds screens and flows | Builds components and renderers, not flows |
| Backend engineer | Builds APIs for screens | Builds guards, services and the runtime |

**Where it pays off**

- **Good fit:** several channels and locales, many journeys built from similar patterns, frequent flow or copy changes, and regulated flows that need consistency and an audit trail.
- **Poor fit:** single-channel products, small teams, and products whose value lies in novel, highly interactive UI.

## Risks and open questions

**Risks**

| Risk | Mitigation |
| --- | --- |
| Records go stale like old journey maps | Check-ins every sprint; steward flags records not reviewed in two sprints |
| Seen as extra process on top of existing work | Link to existing tools instead of duplicating; keep rituals short |
| Journey owners lack authority over the teams doing the work | Each journey is owned inside one stream-aligned team; other teams provide capabilities as services such as guards and invoke targets |
| Too many journeys to manage | Cap golden journeys; only track journeys that matter |
| Health scores gamed or ignored | Worst-of-five scoring; thresholds reviewed at portfolio review |
| Design system lacks a pattern or a channel a journey needs | Gap goes to the design system backlog; a logged, time-boxed exception covers the meantime |
| Design system becomes a bottleneck | Journey teams contribute patterns back under design system review |
| Schemas become too rigid for real needs | Schemas include documented extension points; recurring workarounds become new fields |
| Writing specifications as JSON is too technical for designers | Editor validation and a visual state machine editor in version one; the schema-driven composer later, with JSON only as the stored format |
| Generic hypermedia clients are harder to build than hard-coded screens | Shared renderer library per channel; pilot with one channel first |
| Server round trips make the experience feel slow | Cache views per locale; prefetch likely next states; render optimistically on the client |
| Missing or outdated translations | CI blocks golden and core journeys with missing keys; locale fallback chain to the default language |

**Open questions**

- [ ] How many golden journeys should a product have at most?
- [ ] Which product area runs the pilot?
- [ ] How do journeys that span several products get owned?
- [ ] Which channels are in scope for the pilot, and does the design system cover them today?
- [ ] Which runtime stack does the pilot use: Node, Erlang/Elixir or Java/Spring Boot?

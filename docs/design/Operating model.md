# Operating model

[← Overview](Overview.md)

How journeys are defined, owned, governed, measured and adopted. This part is for product, UX, content and team leads.

## Core concepts

One shared vocabulary keeps the disciplines talking about the same thing. The middle column gives the term people may already use.

| Term | Also called | Meaning |
| --- | --- | --- |
| Atlas | Portfolio | The full portfolio of journeys for a product. |
| Journey | Flow | A finite state machine that takes a user towards a goal, such as "First invoice sent". Named by the user's outcome, not the feature, and independent of any channel. |
| Stage | Phase | A group of steps within a journey, such as Discover, Set up, Use, Return. |
| Step | Screen | A state in the journey's state machine: one user intent or system response, described without reference to a screen or channel. The level that links to patterns, code and events. |
| Transition | User story | A move between steps, fired by a user action or system event and optionally guarded by a condition. |
| Final state | Outcome | An end of the journey with a named outcome, such as success or abandoned. |
| Design system |  | The shared patterns, components, tokens and content rules that give every journey the same look, feel and behaviour. |
| Pattern |  | A reusable solution for a kind of step, such as a form or a review-and-confirm. Defined once, implemented for each channel. |
| Component |  | A standardised building block of the design system, such as a button, summary list or review-and-confirm. |
| Component schema |  | The versioned definition of a component's parameters, their types and which child components it can hold. |
| Step specification |  | A step expressed as a tree of component instances that validates against the component schemas. |
| Copy key | String | A reference in a `text` field to an entry in the copy catalog, resolved to the user's language at runtime. |
| Journey instance | Session | One user's run through a journey, served as a hypermedia resource with its own URL. |
| Action |  | A transition the user can take now, listed in the response with its method and URL. |
| Channel |  | A medium where the user meets the product: web, iOS, Android, email, voice, support. |
| Channel incarnation | Screen variant | How a step appears in one channel, rendered from its step specification by that channel's renderer. |
| Tier | Priority | How critical a journey is. **Golden**: core to the product's value, few in number. **Core**: important, used by many. **Supporting**: needed but low traffic. |
| Journey owner |  | The one person accountable for a journey's health across disciplines and channels. |
| Health score |  | A combined measure of how well the journey performs for users and the business. |
| Journey version |  | A snapshot of the journey's definition at a point in time, with the reason it changed. |

## Journey record

Each journey is a single record that every discipline reads and writes. It is the source of truth; maps, channel designs and dashboards are views of it. Its steps are authored as step specifications in the schema language.

| Field | Owner discipline | Example |
| --- | --- | --- |
| ID and name | Product | `J-014` First invoice sent |
| Persona and goal | UX | Freelancer wants to get paid for the first job |
| Tier | Product | Golden |
| Owner | Product | Named person |
| Channels | Product | Web, iOS, email |
| Stages, states and transitions | UX | Set up profile, add client, create invoice, send |
| Patterns | UX | Pattern per step plus its step specification: a component tree that validates against the design system schemas |
| Channel incarnations | UX and Development | Channel designs and code per step; any exception to the design system, with its reason |
| Research | UX | Findings linked per step |
| Linked work | Development | Epics, tickets, services and feature flags per step |
| Instrumentation | Development | Analytics events per step, tagged by channel |
| Tests | Development | End-to-end test per channel that walks the journey |
| Health metrics | Product and UX | Completion rate, time to complete, satisfaction; per channel and combined |
| Lifecycle state | Owner | Operate |
| Version history | All | Changes with date, author and reason |

A step is where the disciplines meet. Linking designs, tickets, events and tests at step level is what makes impact questions answerable.

**Versioning.** A new version is recorded when states or transitions are added, removed or changed, the target persona or goal changes, the tier changes, or a channel is added or removed. Small copy or visual changes do not create a version.

## Governance lifecycle

This lifecycle governs a journey as a managed asset; it is separate from the journey's own state machine, which describes the user's path. Every journey moves through six governance states. Most of its life is spent looping between Operate and Evolve, and each pass through Define creates a new version.

&#91;embedded content: governance lifecycle · 6 states, 1 loop\]

| State | What happens | Moves on when |
| --- | --- | --- |
| Propose | Someone makes the case for tracking a journey; owner and tier are proposed. | Portfolio council accepts it |
| Define | The trio writes the record and composes each step as a step specification, with metrics and thresholds. | Record is complete and reviewed |
| Build | Channel incarnations are rendered from the specifications; tickets, events and tests are linked to steps. | Journey is live and instrumented |
| Operate | Health is tracked and reviewed at every check-in. | A change is needed, or the journey is no longer needed |
| Evolve | A change is researched and edited as a proposed new version. | Change is planned; it returns to Define as a new version |
| Retire | The journey is removed from the product or merged into another; the record is archived with its history. | End state |

## Organisation

Each journey has one accountable owner and a standing trio from product, UX and development, inside one stream-aligned team. The structure follows Team Topologies: journeys are the streams, and the journey platform and design system are the platforms that serve them.

**Roles**

| Role | Accountable for | Typical holder |
| --- | --- | --- |
| Journey owner | Journey health, priorities, lifecycle decisions | Product manager, or any discipline |
| UX lead | Steps, research, pattern choices, experience quality | Product designer or researcher |
| Content designer | Copy keys, source copy, tone of voice, translation readiness | Content designer or UX writer |
| Engineering lead | Linked work, instrumentation, journey tests | Tech lead |
| Design system team | Patterns, components and tokens for every channel; closing pattern gaps; approving exceptions | Design system designers and engineers |
| Platform team | Journey API, state machine runtime, copy catalog, channel renderers | Platform engineers |
| Atlas steward | Portfolio overview, conventions, tooling, review cadence | Product ops or DesignOps |
| Portfolio council | Tier changes, investment, retirements, channel and locale strategy, journey families per team | Heads of product, design and engineering |

**Team types**

| Team type | In Journey Atlas |
| --- | --- |
| Stream-aligned team | Owns one journey family end to end, such as "Get paid" or "Onboarding". The journey trio sits inside the team. |
| Platform team | Runs the journey platform as an internal product: interpreter, hypermedia API, composer, copy catalog and schema registry. |
| Platform team | The design system team: components and channel renderers, offered as a service. |
| Enabling team | Journey practice, accessibility and content design. Coaches stream teams through the adoption levels, then moves on. |
| Complicated-subsystem team | Only where deep specialism is needed, such as native renderers or a complex guard like a credit check. |

**Ownership.** Each journey has one owning stream-aligned team, and its owner sits in that team. When a journey depends on another team's capability, such as payments, that team provides it as a service: a guard or an `invoke` target. It does not co-own the journey. The portfolio council decides how journey families are assigned to teams.

**Decision rights**

- The journey owner decides changes within a journey.
- The portfolio council decides tiers, new golden journeys, major investment, retirement and team assignment.
- The Atlas steward decides conventions and tooling, and can flag a stale record.

**Cognitive load.** Stream teams no longer build per-channel UI, flow code or translation plumbing. They compose journeys from platform services and focus on outcomes.

**Platform as a product.** The platform's users are the stream teams. It starts as the thinnest viable platform, the version one scope, and grows only when stream teams need more. It is measured on time to a team's first journey change, adoption level per team, and how often teams fall back on the `custom` escape hatch.

**Interaction modes over time**

1. **Pilot:** the platform team and the pilot stream team collaborate closely, discovering schemas and runtime together.
2. **Expand:** the platform moves to X-as-a-Service, with documented schemas, starter repositories and self-service onboarding.
3. **Adoption:** enabling teams facilitate, coaching each stream team through levels 1 to 4 and then stepping away.

**From feature teams.** Existing teams stay. Each journey family goes to the team that changes it most often, and ownership settles over a few quarters without a reorganisation on day one.

## Rituals

Four recurring rituals keep the atlas alive. Cadences are starting points to tune during the pilot.

| Ritual | Cadence | Who | Output |
| --- | --- | --- | --- |
| Journey check-in | Every sprint | Journey trio | Health reviewed, record updated, issues raised |
| Journey impact check | Each planned epic | Engineering lead, journey owners affected | Journeys and steps the work touches, linked in the record |
| Pattern impact check | Each breaking design system change | Design system team, journey owners affected | Journeys and channels the change touches, and a rollout plan |
| Portfolio review | Quarterly | Portfolio council, all journey owners | Grow, fix, hold or retire decision per journey; tier and channel changes |

## Measurement

Every journey gets a health score from five dimensions, each rated green, amber or red. The overall score is the worst of the five, so one weak area cannot hide behind strong ones.

| Dimension | Question | Example signals |
| --- | --- | --- |
| Effectiveness | Do users reach the goal? | Share of journeys reaching a success state, drop-off by transition and channel |
| Efficiency | How hard is it? | Time to complete, steps, errors, support tickets |
| Satisfaction | How does it feel? | Task-level CSAT, research findings |
| Coverage | Can we see and protect it? | Share of steps instrumented, journey tests passing, share of steps with a valid step specification |
| Inclusion | Does it work for everyone? | Accessibility test results, readability, completion gap between groups such as screen-reader users |

Thresholds are set per journey by its trio, because a good completion rate for onboarding differs from one for checkout. Golden journeys must be green on coverage before any other work is planned for them.

At portfolio level, the atlas shows the count of journeys by tier and health, the trend per journey over the last four quarters, and journeys whose record has not been reviewed in two sprints.

## Inclusion and accessibility

Because every journey is built from the same components, schemas and pipeline, inclusion is built in once and enforced everywhere instead of being reviewed screen by screen.

**Baseline.** Every component and renderer meets EN 301 549 v4.1.1, published on 2 September 2026, which aligns with WCAG 2.2 Level A and AA and supports the European Accessibility Act, in force since 28 June 2025. WCAG alone is not enough: EN 301 549 adds requirements for native apps, documentation and support channels.

| Where | What Journey Atlas does |
| --- | --- |
| Component schemas | Images require alternative text or a decorative flag; inputs require a label key; icon buttons require an accessible name. A journey missing them fails CI. |
| Design system | A component is released only after accessibility tests on web, iOS and Android: screen readers, keyboard, switch control and text scaling. |
| State machine | User-facing time limits can be extended or switched off, and progress is saved. Validation flags states with no way back, no edit action and no route to human help, and steps that ask for too many inputs at once. |
| Copy and language | Readability is checked in the copy catalog. Entries can carry an easy-to-read variant, such as *lättläst* Swedish. Right-to-left scripts, local formats and inclusive forms for names, addresses and gender are supported. Key journeys can link to sign language or audio explanations. |
| Channels | A human-assisted channel lets a support agent open the same journey instance and complete it with or for the user. Each step has a performance budget so journeys work on slow networks and older devices. |
| Measurement | Health is split by assistive technology, language, device class and channel. Inclusion is a health dimension, so an inaccessible journey cannot score as healthy. |
| Research and governance | Research panels include people with disabilities, older users, people with low digital skills and non-native speakers; each golden journey is tested with them at least once a year. The composer meets the same standard. The design system team has an accessibility lead who can block releases. |

The three highest-leverage measures are required accessibility fields in the schemas, health split by group, and the human-assisted channel. Each makes exclusion either impossible or visible across every journey at once.

## Adoption and rollout

Journey Atlas is adopted in four levels, so each discipline starts with what it already knows and gets value before the platform exists. Each level is a stable checkpoint, not a half-finished migration.

| Level | What is adopted | What it does not need |
| --- | --- | --- |
| 1. Journey records | Records, owners, tiers and health scores in a shared template; check-ins | Code or tooling |
| 2. State machines | States, transitions and final states, drawn and stored as JSON | Runtime or schemas |
| 3. Schemas and authoring | Component schemas, step specifications, copy keys, validation in CI | Changes to running apps |
| 4. Runtime | Interpreter, hypermedia API, channel renderers | Nothing; the full framework |

**First steps by discipline**

| Discipline | First steps |
| --- | --- |
| Product | Start at level 1 with one record per golden journey, based on the example in the Reference part. Build health dashboards from existing analytics mapped to states. Add "Which journeys does this touch?" to existing planning. |
| UX and design | Draw state machines in a visual editor that exports to XState JSON instead of writing JSON. Map existing screens to patterns as the first design system exercise. Start steps from templates: form, review-and-confirm, error with retry. |
| Content design | Start with a spreadsheet copy catalog of key, languages and notes, imported into the real catalog later. Follow one key-naming rule, `journey.state.element`, checked by a linter. Review copy in context in a rendered preview. |
| Engineering | Work with typed models and clients generated from the schemas in TypeScript, Swift, Kotlin and Java. Start from a starter repository per stack that runs an example journey with one command. Wrap existing components in schemas before rewriting any. Use a logged `custom` component as an escape hatch for what schemas cannot express yet. |
| QA | Review coverage of generated path tests instead of writing flows. Focus exploratory testing on what generation misses: confusing states and copy, and accessibility. |
| Data and analytics | Publish the event naming of journey, state, transition and channel as the first deliverable; at level 1 it maps onto existing events by hand. |

**Support**

- **Sandbox.** A hosted playground with the invoice journey, where edits update web, iOS and Android previews live.
- **First-week guides.** One guide per role, under two pages, with tasks that can be finished in the first week.
- **Champions.** One champion per discipline in the pilot team, pairing with newcomers on their first real change.
- **Early wins.** After the first month, before-and-after examples are shared, such as a copy fix shipped in minutes or a broken path caught by generated tests.

**Rollout**

Prove the working model on a few journeys first, then prove the platform on one journey and one channel, then scale. Both models run side by side until the evidence is in. Each phase has an exit criterion before the next begins.

1. **Pilot the model (levels 1 and 2).** One product area, three to five journeys including at least one golden journey, one trio per journey. Records, state machines, a spreadsheet copy catalog and the event naming.
   - Exit when: every pilot journey has a record, a state machine and a health score, and has been through two check-ins and one impact check.
2. **Pilot the platform (levels 3 and 4).** One golden journey that is mostly forms and confirmations, on the web with Lit and htmx. Schemas for its components and the interpreter; journeys edited as files.
   - Exit when: the journey runs on the platform, and its lead time, defects and health have been compared with the feature-driven baseline.
3. **Expand.** All golden and core journeys reach level 2. Journeys move to level 4 one at a time, channel by channel. The composer is built. First quarterly portfolio review.
   - Exit when: the portfolio council has made at least one grow, fix, hold or retire decision based on the atlas.
4. **Embed.** Supporting journeys added where useful. Automation for stale records and journey tests. First-week guides become part of onboarding for new product, UX, content and engineering staff.

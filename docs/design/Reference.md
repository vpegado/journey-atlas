# Reference

[← Overview](Overview.md)

A fully annotated example journey, the alternatives considered, and every source behind the design.

## Annotated journey: J-014 First invoice sent

A journey is one versioned document, `journeys/J-014.json`. In version one it is edited as a file in a repository; later through the composer. It holds the record, the state machine and a step specification for every state, so the whole journey can be validated, reviewed and diffed as a unit. Copy lives in the shared catalog and is referenced by key. Values below are illustrative.

```json
{
  "$schema": "https://atlas.example.com/schemas/journey/1.json",
  "id": "J-014",
  "name": "First invoice sent",
  "version": 7,
  "tier": "golden",
  "lifecycle": "operate",
  "persona": "freelancer",
  "goal": "Get paid for the first job",
  "trio": { "owner": "pm-invoicing", "ux": "designer-invoicing", "engineering": "tl-invoicing" },
  "channels": ["web", "ios", "email"],
  "locales": ["en", "sv"],

  "health": {
    "effectiveness": { "metric": "success_rate", "green": 0.7, "amber": 0.5 },
    "efficiency": { "metric": "median_minutes_to_final", "green": 10, "amber": 20 },
    "satisfaction": { "metric": "task_csat", "green": 4.2, "amber": 3.8 },
    "coverage": { "metric": "transitions_tested", "green": 1.0, "amber": 0.8 },
    "inclusion": { "metric": "max_completion_gap_between_groups", "green": 0.05, "amber": 0.1 }
  },

  "context": {
    "client": { "$ref": "schemas/client.json" },
    "invoice": { "$ref": "schemas/invoice.json" }
  },
  "data": { "client": "personal" },
  "retention": {
    "finished": { "after": "P90D", "do": "redact" },
    "abandoned": { "after": "P30D", "do": "delete" }
  },

  "stages": [
    { "id": "set-up", "states": ["add-client"] },
    { "id": "invoice", "states": ["create-invoice", "confirm-details", "send-failed"] },
    { "id": "done", "states": ["invoice-sent", "abandoned"] }
  ],

  "machine": {
    "initial": "add-client",
    "anyState": { "timeout": { "after": "P30D", "target": "abandoned" } },
    "guards": {
      "clientIsValid": "Client has a name and a valid email",
      "invoiceHasLines": "Invoice has at least one line",
      "invoiceIsComplete": "Invoice has an amount and a due date"
    },
    "states": {
      "add-client": {
        "view": {
          "component": "Form@3",
          "props": {
            "title": { "key": "j014.add-client.title" },
            "submit": { "component": "Button", "props": { "label": { "key": "common.save" }, "action": "save" } }
          },
          "children": [
            { "component": "TextField@2", "props": { "bind": "client.name", "label": { "key": "j014.client.name" }, "required": true } },
            { "component": "TextField@2", "props": { "bind": "client.email", "label": { "key": "j014.client.email" }, "inputType": "email" } }
          ]
        },
        "on": { "save": { "target": "create-invoice", "guard": "clientIsValid" } }
      },
      "create-invoice": {
        "view": {
          "component": "Form@3",
          "props": {
            "title": { "key": "j014.create-invoice.title" },
            "submit": { "component": "Button", "props": { "label": { "key": "common.next" }, "action": "next" } }
          },
          "children": [
            { "component": "LineItems@1", "props": { "bind": "invoice.lines" } },
            { "component": "DateField@2", "props": { "bind": "invoice.dueDate", "label": { "key": "j014.invoice.due" } } }
          ]
        },
        "on": { "next": { "target": "confirm-details", "guard": "invoiceHasLines" } }
      },
      "confirm-details": {
        "view": {
          "component": "ReviewAndConfirm@2",
          "props": {
            "title": { "key": "invoice.confirm.title" },
            "primaryAction": { "component": "Button", "props": { "label": { "key": "invoice.confirm.send" }, "action": "send" } },
            "secondaryAction": { "component": "Button", "props": { "label": { "key": "common.edit" }, "action": "edit" } }
          },
          "children": [
            { "component": "SummaryList", "props": { "bind": "invoice", "items": ["client", "amount", "dueDate"] } }
          ]
        },
        "on": {
          "send": { "target": "invoice-sent", "guard": "invoiceIsComplete", "invoke": "invoices.send", "onError": "send-failed" },
          "edit": { "target": "create-invoice" }
        }
      },
      "send-failed": {
        "view": {
          "component": "Notice@1",
          "props": {
            "tone": "critical",
            "message": { "key": "j014.send-failed.message" },
            "action": { "component": "Button", "props": { "label": { "key": "common.retry" }, "action": "retry" } }
          }
        },
        "on": { "retry": { "target": "confirm-details" } }
      },
      "invoice-sent": {
        "type": "final",
        "outcome": "success",
        "view": { "component": "Confirmation@1", "props": { "message": { "key": "j014.sent.message" } } }
      },
      "abandoned": { "type": "final", "outcome": "abandoned" }
    }
  },

  "exceptions": [
    { "state": "create-invoice", "channel": "ios", "reason": "LineItems not yet built for iOS", "until": "2027-03-31" }
  ],

  "links": {
    "research": ["research/2026-09-invoicing-interviews"],
    "work": ["INV-212", "INV-240"],
    "tests": ["e2e/J-014.paths.spec.ts"],
    "dashboard": "dashboards/J-014"
  },

  "history": [
    { "version": 7, "date": "2026-11-20", "author": "designer-invoicing", "reason": "Added send-failed state and retry after support tickets" },
    { "version": 6, "date": "2026-10-02", "author": "pm-invoicing", "reason": "Added email channel" }
  ]
}
```

The copy catalog entries this journey uses, shortened:

```json
{
  "invoice.confirm.title": { "en": "Check your invoice", "sv": "Kontrollera din faktura" },
  "invoice.confirm.send": {
    "en": "Send invoice", "sv": "Skicka faktura",
    "variants": { "voice": { "en": "Say send to send the invoice" } }
  },
  "j014.sent.message": {
    "en": "{amount} invoice sent to {client}",
    "sv": "Faktura på {amount} skickad till {client}"
  }
}
```

| Block | Holds | Edited by | Used by |
| --- | --- | --- | --- |
| Header (`id` to `locales`) | Identity, tier, lifecycle, trio, channels, locales | Journey owner | Atlas view, portfolio review |
| `health` | Metric and thresholds per dimension | Journey trio | Health score, dashboards |
| `context` | Data the journey carries, by schema reference | Engineering lead | Runtime, validation |
| `startContext` | The context paths a client may set when it starts the journey, optional; none without it | Engineering lead | Runtime, validation |
| `data` | The context paths that hold `personal` or `sensitive` data, required for golden journeys; steps are sent only the sensitive values they show | Journey owner, engineering lead | Runtime, validation |
| `retention` | How long finished and abandoned instances are kept, and whether they are then deleted or redacted, required for golden journeys; kept for good without it. How long finished ones must be kept even when a person asks for erasure, and why | Journey owner, legal | Runtime, validation |
| `examples` | Named example contexts, optional, for previews of each step | Content designer, engineering lead | Previews, journey inspector |
| `examples` per state | Named example contexts, optional, that only that state needs | Content designer, engineering lead | Previews, journey inspector |
| `stages` | Grouping of states for maps and reporting | UX lead | Atlas view, analytics |
| `machine` | States, transitions, guards, timeouts, final states | Journey trio | Runtime, generated tests, analytics events |
| `view` per state | The step specification, with copy keys and action names | UX lead, content designer | Channel renderers |
| `exceptions` | Deviations from the design system, with reason and end date | UX lead, approved by design system team | Coverage score, design system backlog |
| `links` | Research, work items, tests, dashboards | Whole trio | Impact checks |
| `history` | Version log with reasons | Set on merge | Reviews, audits |

The file holds no channel layouts and no literal copy, so one change to it is one change everywhere. Analytics events and path tests are derived from `machine`, so they are not written by hand.

## Alternatives considered

- **Feature-based portfolio.** Familiar, but it optimises parts instead of user outcomes and does not show cross-team breakage.
- **Static journey maps per project.** Cheap, but this is the decay problem the framework exists to solve.
- **Buying a journey management tool first.** Possible later; the pilot should settle the model and rituals before choosing tooling.
- **Siren as the runtime media type.** Kept as inspiration for actions and links, not adopted. The spec never reached a stable 1.0 and is no longer actively developed. Its entities model domain objects rather than component trees, and its simple form fields would duplicate the richer component schemas. It has no concepts for copy keys, journey state or guards.
- **Off-the-shelf runtimes.** Spring Statemachine, Apache Commons SCXML, compile-time Rust state machine crates and BPMN engines were rejected; the Architecture part gives the reasons.

## Sources

**State machines and runtime**

- [XState](https://github.com/statelyai/xstate)
- [Restate XState integration](https://restate.dev/blog/persistent-serverless-state-machines-with-xstate-and-restate)
- [Restate Spring Boot](https://docs.restate.dev/develop/java/spring-boot)
- [Erlang gen\_statem](https://www.erlang.org/doc/apps/stdlib/gen_statem.md)
- [Temporal Spring Boot integration](https://docs.temporal.io/develop/java/integrations/spring-boot-integration)
- [Spring Statemachine](https://github.com/spring-projects/spring-statemachine)
- [Apache Commons SCXML](https://commons.apache.org/scxml/)

**Hypermedia**

- [Siren](https://github.com/kevinswiber/siren)

**Web channel**

- [Lit](https://lit.dev/)
- [htmx](https://htmx.org/)

**Accessibility**

- [EN 301 549 V4.1.1 publication](https://www.dwt.com/insights/2026/09/european-accessibility-act-ict-standards-update)
- [EAA and WCAG scope](https://accessibilite-produits-services.public.lu/en/actualites/wcag.html)

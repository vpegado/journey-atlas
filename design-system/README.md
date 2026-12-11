# Design system

The components journeys are built from, as described under [Design system and component schemas](../docs/design/Architecture.md#design-system-and-component-schemas) in Architecture. A journey step names a component and fills its props; this folder defines what each component looks like and how it behaves in each channel.

| Part | Where | What it is |
| --- | --- | --- |
| Component schemas | [`schemas/components/`](../schemas/components/) | The contract: every component's props, their types, and the children it holds. Journeys are validated against these files, and all three engines read them. |
| Meta-schema | [`schemas/component.schema.json`](../schemas/component.schema.json) | The format every component schema follows, as JSON Schema. |
| Tokens | [`tokens/tokens.json`](tokens/tokens.json) | Every visual decision: color per theme, type, space, radius, focus and motion. |
| Web | [`web/`](web/) | One Lit custom element per component schema, and the CSS built from the tokens. |
| iOS | [`ios/`](ios/) | So far only generated Swift: the tokens, and every component's props as `Decodable` types, as the `AtlasDesignSystem` target of the root `Package.swift`, with a test that decodes every renderer fixture. |
| Android | [`android/`](android/) | So far only generated Kotlin: the tokens, and every component's props as `@Serializable` classes. |
| Reference | [`components.md`](components.md) | Every component, prop and web mapping, generated from the schemas. |

The web is the only channel built so far. SwiftUI and Compose libraries follow the same schemas and tokens, as planned in [Native renderers](../docs/design/Native%20renderers.md); for now they have their generated code only.

## Principles

- **Steps describe intent, components describe form.** A step says "review and confirm", never "a sheet with two buttons". Each channel decides how the component looks there.
- **Every visual value is a token.** Components never hard-code a color, size or font. The fallbacks in their CSS only keep them readable before `tokens.css` loads.
- **Copy comes from the journey.** Components show only text they are given. Optional props carry the words a component needs for its own controls, such as LineItems' "Add line", so they can be translated like any other copy.
- **Accessible by default.** Both themes meet WCAG AA contrast for every pairing the components use, controls are at least 44 px high, every field has a label, errors are announced, and each step's heading takes focus when the step appears.
- **One way to act.** Every button fires the same `ds-action` event with the action name from the state machine. No component knows which journey it is in.

## Tokens

[`tokens/tokens.json`](tokens/tokens.json) uses the [Design Tokens](https://www.designtokens.org/) format. `base` holds values that every theme shares, and `themes.light` and `themes.dark` hold the colors, with the same names in both. The web build turns them into CSS custom properties named `--ds-<group>-<name>`, such as `--ds-color-accent` or `--ds-space-4`.

The dark theme follows the operating system. A page or any element can set `data-theme="light"` or `data-theme="dark"` to choose one.

To rebrand, change the values in `tokens.json`; the contrast test tells you if a pairing drops below AA.

## Using the web components

```html
<link rel="stylesheet" href="tokens.css" />
<script type="module" src="ds.js"></script>

<ds-form heading="Who is the invoice for?">
  <ds-text-field name="client.name" label="Client name" required></ds-text-field>
  <ds-text-field name="client.email" label="Client email" input-type="email"></ds-text-field>
  <ds-button slot="submit" action="save" variant="primary">Save</ds-button>
</ds-form>

<script type="module">
  document.addEventListener('ds-action', (e) => {
    // e.detail is { action: 'save', values: { 'client.name': 'Acme AB', 'client.email': '…' } }
  });
</script>
```

- **Actions.** A button fires `ds-action` with `{ action }`. A surrounding `ds-form` adds `values`: each field's typed value, keyed by its `name`, which is the step's `bind` path. That object is the body the journey API expects for an event. Only the `submit` button gets values; a form's `secondary-action`, such as Back, passes through without checking or sending the fields. An action a component fires on its own, such as a waiting step checking again, has `auto: true`.
- **Validation.** For the button in its `submit` slot, a form checks its fields first. If one is invalid, the event stops at the form, the field shows its message, and focus moves to it. Messages come from the browser, so they are already in the user's language. Field errors returned by the API can be shown with each field's `error` attribute.
- **Starting values.** A field's `value` attribute sets the value it starts from, in the same form it submits: text, a number, `YYYY-MM-DD`, or JSON for LineItems.
- **Native forms.** Input components are form-associated custom elements, so they also submit inside a plain `<form>`, as htmx expects. LineItems submits its lines as JSON.
- **Focus.** After showing a new step, call `focusHeading()` on its top-level element so screen readers announce it.
- **Waiting.** `ds-waiting` fires its `action` every `interval` seconds while it is on the page. Update its `message` attribute in place to have the change announced; a new element starts a new timer.
- **First paint.** `tokens.css` gives undefined elements a readable block layout until the script loads.

How every schema prop becomes an attribute, slot or text content is in [`web/src/mapping.ts`](web/src/mapping.ts) and in the [reference](components.md). The tests check that mapping against both the schemas and the elements.

```sh
cd design-system/web
npm install
npm test            # schemas, mapping, components, tokens, docs
npm run typecheck
npm run build       # dist/tokens.css, dist/ds.js, dist/gallery/
npm run gallery     # serves the gallery at http://localhost:8010/gallery/
npm run docs        # regenerates components.md
npm run native      # regenerates the Swift and Kotlin in ios/ and android/
```

The gallery shows J-014's steps, every component in both themes, and the token values, with a log of the actions each button fires.

## Generated code for iOS and Android

`npm run native` in `web/` writes the tokens and every component's props as Swift and Kotlin, from `tokens.json` and the schemas:

| File | Holds |
| --- | --- |
| [`ios/…/Generated/Tokens.swift`](ios/Sources/AtlasDesignSystem/Generated/Tokens.swift) | `AtlasTokens`, every token named as on the web without `--ds-`, such as `colorText` or `space4` |
| [`ios/…/Generated/Props.swift`](ios/Sources/AtlasDesignSystem/Generated/Props.swift) | One `Decodable` struct per component, such as `ButtonProps`, with its name and major version |
| [`android/…/generated/Tokens.kt`](android/src/main/kotlin/journeyatlas/designsystem/generated/Tokens.kt) | The same tokens in Kotlin |
| [`android/…/generated/Props.kt`](android/src/main/kotlin/journeyatlas/designsystem/generated/Props.kt) | One `@Serializable` class per component, in `journeyatlas.designsystem.generated` |

- **Tokens** are plain values, with no SwiftUI or Compose types, so the files build anywhere; the components turn them into colours and fonts. Colours hold the light and dark value. Dimensions are in points and dp, with 1rem as 16, durations in seconds on iOS and milliseconds on Android. Font families are left out: apps use the system font.
- **Props** cover the props only, not children, which the renderer draws from the view. Copy props are strings, since the engine resolves them. A nested component, such as a form's submit button, is `Nested<ButtonProps>`. Props from a newer minor version of a schema are ignored: Swift's decoder does that already, and Kotlin needs `ignoreUnknownKeys`.
- `atlasComponents` lists every component with its major version, for the `Journey-Components` header.

The tests fail when the files are out of date, as they do for `components.md`.

## Changing a component

1. Edit its schema in `schemas/components/` and bump its version: minor for a new optional prop, major for removing or renaming a prop or changing its children. A major change needs a pattern impact check on every journey that uses the component.
2. Update the element in `web/src/components/` and its entry in `web/src/mapping.ts`.
3. Run `npm run docs`, `npm run native`, `npm test`, and the [conformance suite](../conformance/) for each engine, since the engines validate journeys against the schemas.

A new component follows the same steps, plus a new schema file, an element registered in `web/src/index.ts`, and an example in the gallery. The tests fail until the schema, mapping and element agree.

## Open items

- **Native channels.** SwiftUI and Compose components, as planned in [Native renderers](../docs/design/Native%20renderers.md). Their tokens and props models are generated already. They need a macOS build machine and the Android SDK.
- **Messages with numbers and dates.** The [web renderer](../web-renderer/README.md) formats summary values for the locale, but values inside a message are shown as stored until the copy resolver supports ICU `number` and `date` arguments.

# Design system

The components journeys are built from, as described under [Design system and component schemas](../docs/design/Architecture.md#design-system-and-component-schemas) in Architecture. A journey step names a component and fills its props; this folder defines what each component looks like and how it behaves in each channel.

| Part | Where | What it is |
| --- | --- | --- |
| Component schemas | [`schemas/components/`](../schemas/components/) | The contract: every component's props, their types, and the children it holds. Journeys are validated against these files, and all three engines read them. |
| Meta-schema | [`schemas/component.schema.json`](../schemas/component.schema.json) | The format every component schema follows, as JSON Schema. |
| Tokens | [`tokens/tokens.json`](tokens/tokens.json) | Every visual decision: color per theme, type, space, radius, focus and motion. |
| Web | [`web/`](web/) | One Lit custom element per component schema, and the CSS built from the tokens. |
| iOS | [`ios/`](ios/) | One SwiftUI view per component schema, its registry for the [iOS renderer](../renderers/swift/README.md) and a gallery, as the `AtlasDesignSystem` product of the root `Package.swift`; with the tokens and props generated. |
| Android | [`android/`](android/) | One Compose view per component schema, its registry for the [Android renderer](../renderers/kotlin/README.md), its theme and a gallery, built with the Android renderer's Gradle build; with the tokens and props generated. |
| Reference | [`components.md`](components.md) | Every component and prop, how the web element receives it, and how iOS and Android draw it, generated from the schemas, the web mapping and [`native-mapping.json`](native-mapping.json). |

Every component is drawn on the web, on iOS and on Android, from the same schemas and tokens, as planned in [Native renderers](../docs/design/Native%20renderers.md).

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
- **Props** cover the props only, not children, which the renderer draws from the view. Copy props are strings, since the engine resolves them. A nested component, such as a form's submit button, is `Nested<ButtonProps>`. Props from a newer minor version of a schema are ignored: Swift's decoder does that already, and Kotlin needs `ignoreUnknownKeys`. An enum prop whose schema names a `fallback` reads a value it does not know as that one, such as a button's `variant` as `secondary`, so a value added in a newer minor version still draws.
- `atlasComponents` lists every component with its major version, for the `Journey-Components` header.

The tests fail when the files are out of date, as they do for `components.md`.

## Using the iOS and Android components

Each platform's design system gives its renderer a registry with every component, and a preview that draws a step with no engine:

| | iOS | Android |
| --- | --- | --- |
| Registry | `ComponentRegistry.atlas` | `atlasRegistry()`, with `AtlasTheme { }` around the journey |
| One step, sending nothing | `AtlasStepPreview(step:fired:)` | `AtlasStepPreview(step, fired = …)` |
| Gallery | `AtlasGallery(entries:)` | `AtlasGallery(entries)` |

```swift
let renderer = JourneyRenderer(engine: engineURL, registry: .atlas)
JourneyView(renderer: renderer, start: "J-014")
```

```kotlin
val renderer = JourneyRenderer(engine = "https://atlas.example.com/atlas", registry = atlasRegistry())
AtlasTheme { Journey(renderer, start = "J-014") }
```

They keep each schema's content and behaviour in the platform's own form: the system's controls on iOS, Material 3 on Android. [`components.md`](components.md) says how each component is drawn on each platform. What they do alike:

- **Buttons** are left out when the engine does not offer their action, and are `secondary` unless the journey says otherwise, as on the web.
- **A form's submit** checks its required fields first, says which are empty, and sends nothing until they are filled in; then it sends every field under it by `bind`. Other actions send no values.
- **Amounts** are read as the web's MoneyField reads them: `12 500`, `12500.50` or `12 500,50`. Text that is not an amount is sent as typed, so the engine's error says what is wrong.
- **Dates** are sent as YYYY-MM-DD and chosen with the system's picker. A field shows no date until one is chosen, so no date is sent that the person did not pick.
- **A waiting step** fires its action on its own at its interval while the app is in the foreground, and its new message is announced when the step is updated in place.
- **Their own words**, for controls a journey's copy does not name, such as Choose a date or a field's "Fill in this field.", are in English and Swedish in `AtlasWords`, as the browser gives the web's.

The gallery takes the steps it shows from the host: the [sample apps](../docs/design/Native%20renderers.md#delivery) give it the renderer fixtures, every state of J-014 to J-017.

### Tests

- **Contract**: every renderer fixture is drawn with no fallback, and every action the engine offers has a control. Each registry has exactly the components in `native-mapping.json`, at the major versions of the schemas; a component the mapping leaves out is on the web only.
- **Snapshots**: one step per state of J-014 and J-015, in light, in dark and at the largest text size. On iOS, [swift-snapshot-testing](https://github.com/pointfreeco/swift-snapshot-testing) draws them on an iPhone simulator, from `xcodebuild test`; a new or changed image is recorded, fails the test, and CI uploads it, so it is reviewed with the change. On Android, [Paparazzi](https://github.com/cashapp/paparazzi) draws them on the JVM: `./gradlew recordPaparazziDebug` records them, and CI runs `verifyPaparazziDebug`.

```sh
xcodebuild test -scheme JourneyAtlas-Package -destination 'platform=iOS Simulator,name=iPhone 16'   # from the root, on macOS
cd renderers/kotlin && ./gradlew :design-system:testDebugUnitTest verifyPaparazziDebug
```

## Changing a component

1. Edit its schema in `schemas/components/` and bump its version. Apps already installed keep the version they were built with, so a change they cannot follow is a major version:
   - **Minor:** a new optional prop, a new value in an enum that has a `fallback`, a new allowed child.
   - **Major:** a removed or renamed prop, a prop that becomes required or changes type, a new required prop, a removed enum value, a new value in an enum with no `fallback`, a prop that gains or loses its list of values without a `fallback`, and children that are newly drawn, no longer allowed, or fewer or more limited.

   `npm run schema-changes` compares the schemas with `origin/main`, or the commit you give it, and fails on a change that needs a major version but has none; CI runs it on every pull request. Every enum prop names a `fallback`, one of its values, which the tests check. A major change needs a pattern impact check on every journey that uses the component.
2. Update the element in `web/src/components/` and its entry in `web/src/mapping.ts`.
3. Update the SwiftUI view in `ios/Sources/AtlasDesignSystem/Components/`, the Compose view in `android/src/main/kotlin/journeyatlas/designsystem/`, and their entry in `native-mapping.json`. A new major version is registered next to the old one, so apps keep drawing journeys that use either. The previous version's schema is kept too, renamed to `<Component>@<major>.json`, such as `Form@3.json`, so engines still accept journeys and apps that use it; the tests check the name and that it is below the current version. The new major declares a `downgrade` to the previous one, props renamed, dropped or mapped, so engines can draw a step in the old version for apps that only have that; or `"downgrade": { "none": "<why>" }` when it cannot be written, and the schema change check refuses a new major with neither. Retiring the old version later is a decision made by hand, by deleting the file.
4. If a journey on iOS or Android uses the new major, the oldest supported app cannot draw it until it has it, unless the downgrade reaches it: see [Release order](#release-order).
5. Run `npm run docs`, `npm run native`, `npm test`, both platforms' tests, and the [conformance suite](../conformance/) for each engine, since the engines validate journeys against the schemas. Record the snapshots again if a component looks different on purpose.

A new component follows the same steps, plus a new schema file, an element registered in `web/src/index.ts`, a view in each platform's registry, and an example in the gallery. The tests fail until the schema, mapping, element and both registries agree.

A new component can start on the web only, as `SplitView`, `NavList`, `NavItem`, `ItemList` and `Article` have for [J-018](../journeys/J-018.md): leave it out of `native-mapping.json`. `npm run native` then leaves it out of the generated props and `atlasComponents`, so apps neither decode it nor name it in `Journey-Components`, and the engine sends them a [fallback step](../engines/README.md#fallback-steps) for a step that uses it. `components.md` says it is not drawn yet on iOS and Android. A journey that uses one should list only `web` in its channels until both platforms draw it, or the hosts' [release order](#release-order) check holds its steps back.

## Release order

[`supported.json`](supported.json) lists, for iOS and Android, the oldest app version still supported and every component and major version it can draw. It is changed by hand, when that app changes or stops being supported; a test checks it names only versions that are current or kept.

Each host's validation (`npm run validate`, `mix atlas.validate`, `--validate`), which CI runs, fails on a step of a journey offered on that platform that the oldest app would get as a [fallback](../engines/README.md#fallback-steps), even with every downgrade, and names the step and the components it lacks. Either the journey waits until the apps have them and `supported.json` moves on, or the fallback is accepted for that step, with why:

```json
"accepted": { "J-014.confirm-details": "Shown on the web until the apps reach 1.3" }
```

The [renderer fixtures](../conformance/README.md#renderer-fixtures) are drawn again for the oldest apps, and both platforms' tests check that those apps can draw every step of their journeys.

## Open items

- **Messages with numbers and dates.** The [web renderer](../renderers/node/README.md) formats summary values for the locale, but values inside a message are shown as stored until the copy resolver supports ICU `number` and `date` arguments.

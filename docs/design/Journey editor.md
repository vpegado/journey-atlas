# Journey editor

[← Overview](Overview.md)

Delivered in the five pull requests listed under [Delivery](#delivery); the renderer's [README](../../renderers/node/README.md#journey-editor) describes the editor as built. A feature plan: editing in the [journey inspector](Journey%20inspector.md). A designer, writer or engineer changes a journey in the browser, sees each change drawn by the host's design system and on the flow chart as they make it, and downloads the changed journey file, and the copy catalog when its text changed, to put in place of the files in the repository by hand. The change then goes through review like any other. It is the first step towards the [composer](Architecture.md#authoring), which later saves a proposed version for the journey trio to review without a file changing hands.

## Goals

- **Edit everything a journey file holds** that people now edit by hand: the record, stages, states, transitions, views and their props and children, copy, and examples.
- **Offer only what is valid.** Components come from the schemas, guards, side effects and providers from what the host implements, and copy keys from the catalog, so most mistakes cannot be made. What can still go wrong, the engine's own validation reports while editing, with the same messages as at startup.
- **See the change.** Every edit redraws the step in the preview and the flow chart, from the draft, before anything is downloaded.
- **Hand over a file that diffs cleanly.** The download is the journey file as it was, with only the edits changed, so a review shows the change and nothing else.
- **Stay generic.** Like the inspector, the editor holds no journey-specific code, reads only through the engine's API, and works in front of any of the three engines.

## Not in scope

- **Saving.** Nothing the editor does changes a file, an engine or an instance. A person downloads the files and puts them in the repository. Saving to a branch or pull request is in [Later](#later).
- **Implementing guards, side effects and providers.** They are code in the host. The editor can declare a new guard, with its description, but the engine refuses the journey until the host implements it, and the editor says so.
- **Context schemas.** The editor shows the journey's `context` and lets a person add or remove a top-level key that points to an existing schema in `schemas/context/`; writing a new schema stays a file edit.
- **Native previews.** As in the inspector, the preview is the web renderer's. See [Later](#later).
- **Several people on one draft, and drafts kept on the server.** A draft lives in one browser. See [Decisions](#decisions).

## What the engine has to offer

The inspector reads a journey as loaded, in normalised form, and previews it as loaded. An editor needs more: the file as written, everything a draft may choose from, and validation and previews of a draft that is not loaded. These are additions to the [shared contract](../../engines/README.md#contract), in all three engines, with conformance tests, behind the same `inspector` option as the inspector's endpoints. None of them changes anything on the server.

### `GET /journeys/{id}/source`

The journey's file as read from disk: `{ "path", "text" }`, where `path` is relative to the host's base folder, the repository's root here, such as `journeys/J-014.json`, and `text` is the file's content, byte for byte. Engines read no files, so the host gives them the files as read, with their file helpers. The editor edits this, not the definition: the definition turns a state name in `on` into `{ "target" }` and, in Elixir, loses key order, so a file rebuilt from it would differ from the original on every line.

### `GET /copy/source`

Every file in `COPY_FILES`, in order, as `{ "files": [{ "path", "text" }] }`, with `path` relative to the same base folder, such as `copy/catalog.json`. The editor adds a new key to the file the person chooses, changes an existing key in the file that holds it, and downloads each file it changed.

### `GET /authoring`

What a draft may use, in one answer:

| Field | Holds |
| --- | --- |
| `components` | Every component schema the engine loaded, every kept major version included, as written |
| `guards`, `services`, `providers` | The names the host implements |
| `contextRefs` | Every context schema the loaded journeys point to, by `$ref`, which a draft may point to too |
| `supported` | The oldest supported apps, from [`SUPPORTED_APPS`](../../design-system/README.md#release-order), as the host gives them, or `null` |

The engines accept any channel, locale, tier or lifecycle, so the editor offers the ones the loaded journeys use, from their definitions, and lets a person type another.

### `POST /drafts/validate`

Body: `{ "journey", "copy" }`, a journey file and, optionally, copy entries that add to or replace the loaded catalog's. Answer: `{ "errors": [...] }`, the messages the engine would give for that file at startup, with the journey compiled against the loaded schemas, handlers and copy plus the draft's copy. A valid draft answers `{ "errors": [] }`. Nothing is loaded.

The release-order check stays in the hosts' validation. The editor warns about it itself: it previews each step of the draft with the oldest app's components from `supported` in `Journey-Components`, and a step that comes back as a fallback holds the journey back on that app.

### `POST /drafts/preview`

Body: `{ "journey", "copy", "state", "context" }`. Draws a state of the draft exactly as [`POST /journeys/{id}/states/{state}/preview`](../../engines/README.md#inspector) draws one of a loaded journey, with the same answer. A draft that does not compile is `422 invalid-journey` with its `errors`, so a step can still be previewed while another state is broken only if the draft as a whole compiles; the editor shows the errors in place of the preview.

## The draft

A draft is the source text parsed into JSON, plus copy changes. It lives in the browser's `localStorage`, keyed by journey and by the source's hash, so a page reload keeps it and two journeys can be edited at once. The renderer keeps no drafts: it holds a draft only for the request that changes it. **Download draft** saves a draft as a file, and **Open draft** loads one, to move it between browsers or keep it for later; it is not a file for the repository.

Each edit is a small operation on the draft, such as "rename state `send-failed` to `sending-failed`" or "set prop `title` of the view of `add-client` to key `j014.add-client.title`". The page posts the draft and the operation to the renderer; the renderer applies it, validates the result through the engine, and answers with the redrawn editor and the new draft. A small script, `editor.js`, posts them and keeps the draft, rather than htmx, because the draft travels in the request's body and is kept in the browser after each answer. Keeping operations on the server keeps the browser's script small and makes them testable as plain functions.

Operations keep the journey consistent:

- **Renaming a state** renames it in `initial`, `stages`, every `target` and `onError`, and the state-name form of transitions.
- **Deleting a state** that something still leads to is refused, with the transitions that lead to it listed.
- **Renaming an event** keeps the view's buttons in step: every `action` that named it is renamed too.
- **Changing a component** keeps the props the new one has, and drops the rest, with a note.

If the source changes on the server while a draft is open, such as after a `git pull`, the editor says so on load and offers to keep the draft, start again from the new source, or download the draft anyway.

## The editor's pages

The editor is a mode of the inspector's [workspace](Journey%20inspector.md#the-workspace), turned on with a renderer option, `editor`, off by default. An **Edit** button on a journey's page starts a draft; while one is open, the workspace shows an edit panel beside the preview, and every state page reads from the draft.

- **Record.** Name, goal, persona, tier, lifecycle, trio, channels and locales, health thresholds, links, and exceptions, as forms.
- **Stages and states.** Add, rename, delete and reorder states, and move them between stages, in the sidebar's tree. Pick a state's kind: step, decision or final, with its outcome.
- **Transitions.** For each event: target, guard, side effect, `onError` and `checkRequired`; for a decision, its `always` entries in order; for the journey, `anyState` events and timers with their durations. Guards, side effects and targets are lists to choose from.
- **Views.** Choose the root component from those the schemas allow, then edit its props through forms generated from the component's schema: a text prop picks a copy key or makes a new one, an enum prop is a list, an action prop picks one of the state's events, and a nested component, such as a button, opens its own form. Children are added, removed and reordered from those the schema allows. Each component shows its major version, and offers a newer one when there is one.
- **Copy.** A new key is named from the journey and state, such as `j016.about.title`, its text is typed in each of the journey's locales side by side, and, when `COPY_FILES` lists several files, the person chooses which one it goes into; an existing key can be edited, with a note listing the other journeys and states that use it. Text left empty in a locale the journey needs is a validation error, as at startup.
- **Examples.** The journey's and each state's examples as JSON, with the keys the journey declares offered.
- **Problems.** A panel lists the validation errors of the draft, each linked to the state it is about, and the release-order warnings for each app platform.

The flow chart is redrawn from the draft after each edit, and clicking a node or an edge opens it in the edit panel. Dragging on the chart is in [Later](#later).

## The download

**Download** is enabled when the draft has no validation errors, except those only the host can fix, such as a guard it does not implement yet, which are listed in the download dialog as work to do. The dialog:

1. Asks for the reason for the change, and the author, for a new entry at the top of `history`, and bumps `version` by one. An engine already warns when a journey changes without a version bump, so this keeps the two in step.
2. Shows the change as a line diff against the source, for the journey file and, when copy changed, the catalog file.
3. Downloads the journey file under its own name, such as `J-016.json`, and each copy file that changed under its own, such as `catalog.json`. A browser downloads each file on its own, so there is no archive to unpack.
4. Says where each file goes, from the source paths, and what to run before opening a pull request: the host's validation and, for a change to what the engines draw, the [renderer fixtures](../../conformance/README.md#renderer-fixtures).

A **new journey** starts from a small template with the next free id, one step and one final state, and downloads as a new file.

## A file that diffs cleanly

JSON has no single layout, and the journey files here mix them: J-014 keeps short objects on one line, J-016 has every key on its own line. A file written back by `JSON.stringify` would change most lines of J-014 and hide the edit in the diff.

So the first step adds a canonical layout for journey and copy files, as a small formatter in the renderer: two-space indentation, keys in the order they are written, and an object or array on one line when it fits in 100 characters and holds no object or array that does not. Every journey file and the copy catalog are reformatted to it once, in a change of their own with no other edits, and CI checks that they stay so. The editor writes the same layout, so a download differs from the source only where the draft does.

## Later

- **Save as a pull request.** With a token for the repository's host, the editor commits the files to a branch and opens a pull request with the history entry as its description, which is the composer's "proposed journey version, reviewed by the journey trio".
- **Edit on the chart.** Drag from one node to another to add a transition, and drag nodes between stages.
- **Previews in other channels.** The native renderers draw a draft's preview from `POST /drafts/preview`, in their galleries.
- **Context schemas.** Add and edit context schemas, and check examples against them.
- **Comments.** Notes on a state, kept with the draft, for reviewers.

## Delivery

Each step is one pull request that passes on its own.

| # | Change | Scope | Areas |
| --- | --- | --- | --- |
| 1 | The canonical JSON layout: the formatter, every journey file and the copy catalog reformatted, and the CI check. No content changes | `refactor` | `renderers/node/`, `journeys/`, `copy/`, `.github/` |
| 2 | `GET /journeys/{id}/source`, `GET /copy/source`, `GET /authoring`, `POST /drafts/validate` and `POST /drafts/preview`, in all three engines, with conformance tests | `feat(engines)` | `engines/`, `conformance/` |
| 3 | The draft, its operations for the record, stages, states and transitions, the problems panel, the chart from the draft, and the download with its diff, history entry and version bump | `feat(renderer)` | `renderers/node/` |
| 4 | Views and copy: components and props from the schemas, children, copy keys new and existing, and the release-order warnings | `feat(renderer)` | `renderers/node/` |
| 5 | Examples, new journeys from the template, and the editor on in `hosts/web`'s development setup, with docs | `feat(renderer)`, `feat(hosts)` | `renderers/node/`, `hosts/web/` |

None of these is breaking: the engine endpoints are new and off unless `inspector` is on, and the editor is off unless the renderer's `editor` option is on. Step 1 changes how the files look, not what they mean, so the renderer fixtures stay the same.

### Tests

- **Conformance**: `source` answers each journey's file byte for byte; `authoring` lists the conformance schemas and handlers; `validate` answers `[]` for every journey file here and the expected messages for each file in `conformance/invalid`, the same as at startup; `preview` of a draft equal to a loaded journey answers what the loaded journey's preview answers; all of them `404` with the inspector off.
- **Renderer**: each operation on a fixture journey, as a function; the formatter on every journey file, so that parsing and formatting a file gives it back unchanged; a whole edit session against the fake engine, from **Edit** to the downloaded files.
- **Host**: in `hosts/web`, a draft of J-014 with one changed title validates against the Node engine, previews with the new text, and downloads a file whose diff against the source is that one line and the history entry.

## Decisions

- **Who may edit.** The editor changes nothing on the server, so `INSPECTOR` and the renderer's `editor` option are all there is: a deployment does not turn the editor on for some people and the inspector for others.
- **Which copy file new keys go into.** When `COPY_FILES` lists several files, the person chooses one in the editor, for each new key. See [The editor's pages](#the-editors-pages).
- **Drafts stay in the browser.** The renderer keeps no drafts at this stage. A draft lives in the browser's storage, and **Download draft** and **Open draft** move one between browsers. See [The draft](#the-draft).

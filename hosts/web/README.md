# Web host

This repository's web front end on the [web renderer library](../../renderers/node/): it serves journeys from one engine with the [design system](../../design-system/README.md) in [`design-system/web`](../../design-system/web/). It is also an example of a host: a project of your own would give the renderer its own design system instead.

| File | Role |
| --- | --- |
| [`src/main.ts`](src/main.ts) | The design system as the renderer uses it: its mapping, its built `ds.js` and `tokens.css`, and the `ds-action` event its components fire. Starts the renderer on `PORT` in front of `ENGINE_URL`, with the journey inspector when `INSPECTOR=true`, and its editor when `EDITOR=true` too |
| [`src/oidc.ts`](src/oidc.ts) | Signing in with OpenID Connect, when `OIDC_ISSUER` is set; see [below](#signing-in-with-openid-connect) |
| [`src/app-links.ts`](src/app-links.ts) | The files that let the iOS and Android apps open journey addresses; see [below](#opening-journeys-in-the-apps) |
| [`dev/provider.ts`](dev/provider.ts) | A test provider, to try that on your own computer |
| [`public/atlas-theme.css`](public/atlas-theme.css) | Sets the renderer's `--atlas-*` page style from the design system's tokens |
| [`test/e2e.test.ts`](test/e2e.test.ts) | J-014 and J-015 end to end, sessions, signing in with J-015 and out again, and every state of J-014 to J-019 in the inspector, against the Node engine on a throwaway database, and every state of both in the inspector |
| [`test/app-links.test.ts`](test/app-links.test.ts) | Those files, which addresses they cover, and their settings |
| [`test/oidc.test.ts`](test/oidc.test.ts) | Signing in with OpenID Connect and out again, end to end against the test provider and the Node engine |

Needs Node 24 (see [`mise.toml`](../../mise.toml)) and a running engine.

```sh
(cd ../../design-system/web && npm install && npm run build)
(cd ../../renderers/node && npm install)   # the renderer's own dependencies
npm install         # links the renderer from renderers/node
ENGINE_URL=http://localhost:4001 PORT=4000 npm start   # then open http://localhost:4000
npm run dev         # the same with the inspector, restarting when the renderer's code or the design system mapping changes
npm run typecheck
npm test            # end to end against the Node engine; needs it installed (hosts/node) and Postgres
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `ENGINE_URL` | `http://localhost:4001` | The engine's JSON API; the Node engine's default port |
| `PORT` | `4000` | The renderer's port |
| `COOKIE_SECURE` | `true` | `false` lets the [session's cookie](../../renderers/node/README.md#sessions) be set over plain HTTP, which Safari needs on `http://localhost`. For development only |
| `OIDC_ISSUER` | none | The issuer URL of an OpenID Connect provider, to [sign people in with it](#signing-in-with-openid-connect) instead of with J-015. The rows below are only for this |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | none, required | What the provider knows this site as |
| `PUBLIC_URL` | `http://localhost:<PORT>` | This site's URL as browsers see it |
| `SESSION_SECRET` | none, required | Shared with the engine's host, which trusts headers signed with it |
| `IOS_APP_IDS` | none | The iOS apps that [open journey addresses](#opening-journeys-in-the-apps), separated by commas, each as `<team id>.<bundle id>` |
| `ANDROID_PACKAGE`, `ANDROID_CERT_FINGERPRINTS` | none | The Android app that does, and the SHA-256 fingerprints of the certificates it is signed with, separated by commas |
| `INSPECTOR` | `false` | `true` serves the [journey inspector](../../renderers/node/README.md#journey-inspector) under `/inspector/`. `npm run dev` sets it |
| `EDITOR` | `false` | With `INSPECTOR=true`, `true` offers the [journey editor](../../renderers/node/README.md#journey-editor) in the inspector. `npm run dev` sets it |

## Sessions

The renderer has [`sessions`](../../renderers/node/README.md#sessions) on, with [J-015](../../journeys/J-015.md) to sign in. In front of an engine host with `SESSIONS=tokens`, each browser reaches only its own journeys: open a journey's address in another browser, and it asks you to sign in. In front of one with `SESSIONS=open`, nothing changes.

## Opening journeys in the apps

A journey's address, such as `https://example.com/send-first-invoice/3f2a90c1d4e5b678/set-up` in an email, opens in the app when it is installed, at the instance's current step, and in the browser when it is not. These are Universal Links on iOS and App Links on Android. The site and the app must name each other:

1. **The site** needs a domain of its own over HTTPS. Set `IOS_APP_IDS`, and `ANDROID_PACKAGE` with `ANDROID_CERT_FINGERPRINTS`. It then serves `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`; a proxy in front must pass both on without a redirect. With Play App Signing, the fingerprint is the one the Play Console shows, not your upload key's.
2. **The apps** must be built for the domain: see the READMEs of the [iOS](../ios/README.md#opening-links) and [Android](../android/README.md#opening-links) sample apps.
3. **Check it** once the site is up:

   ```sh
   curl -i https://example.com/.well-known/apple-app-site-association
   curl "https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://example.com&relation=delegate_permission/common.handle_all_urls"
   ```

   iOS fetches the file through Apple's servers, which keep a copy, so a change can take a day to reach phones.

Only journey addresses open in the apps: the start page, the sign-in callback, the inspector and the assets stay in the browser. An address holds no secret: with [sessions](#sessions), someone the instance does not belong to is asked to sign in, in the app as in the browser.

This has not been tried with a real domain yet, since this repository has none.

## Signing in with OpenID Connect

A worked example of signing people in with a provider such as Entra ID, Google, Okta or Keycloak, in [`src/oidc.ts`](src/oidc.ts). No journey, engine or renderer code is about OpenID Connect: this front end is the gateway in front of the engine.

```
browser  ──cookie──▶  hosts/web  ──signed Journey-Session header──▶  engine host, SESSIONS=gateway
   └───── signs in at the provider, and comes back to /sign-in/callback ─────┘
```

To try it, start each of these in a terminal of its own, in the folder named, with Postgres running:

```sh
# hosts/web: a test provider, where you pick who to be
npm run provider
# hosts/node, or hosts/elixir and hosts/java with their own start command and port
SESSIONS=gateway SESSION_SECRET=change-me npm start
# hosts/web
OIDC_ISSUER=http://localhost:4005 OIDC_CLIENT_ID=journey-atlas OIDC_CLIENT_SECRET=test-only SESSION_SECRET=change-me npm start
```

Start a journey on <http://localhost:4000> and copy its address, then go back to the start page and sign in. Open the address in a private window: it asks you to sign in there too. As the same person you come back to the journey; as the other one, it can't be found.

With a real provider, register a web application there with the redirect URI `<PUBLIC_URL>/sign-in/callback` and the sign-out redirect URI `<PUBLIC_URL>/`, and set the variables to what it gives you. The front end reads the rest from the provider's discovery document.

What it does:

- **A visitor starts anonymous.** The first journey they start gives them a session, so signing in can wait until it is needed. Afterwards the journeys they had started are theirs.
- **Signing in** is the authorization code flow with PKCE, a `state` and a `nonce`, through [`openid-client`](https://github.com/panva/openid-client), which also checks the ID token's signature, issuer, audience and expiry. The browser gets a new cookie, so one planted before is worth nothing. The provider's tokens never reach the browser, except the ID token when signing out, as the standard has it.
- **The user's id** for the engine is the provider's issuer and `sub` together, since `sub` alone is unique only within one provider. Names and email addresses can change, so they are not used, or asked for.
- **Each request** to the engine carries a header signed with `SESSION_SECRET` that is good for a minute. Keep the engine reachable only from here all the same.
- **Signing out** ends the session here, and at the provider when it has a page for it.

What a project of your own needs to change or add:

- **A shared store.** Sessions are in this process's memory, so a restart signs everyone out and a second process would not know them.
- **One way to sign in.** Leave J-015 out. A session that a journey has signed in as one user is refused when the provider then says it is another, until the person signs out.
- **Apps.** iOS and Android sign in with their platform's own libraries and send the access token in the renderer's `headers`. Something in front of the engine must check it and sign the `Journey-Session` header, as this front end does for browsers.
- **How and when someone signed in.** The header carries neither, so guards that ask for a recent or strong sign-in never hold. Use the provider's `max_age` or `acr_values`, and check them here.

## Journey inspector

The inspector shows every journey: its flow chart, and each state as the design system draws it, with the journey's examples, in every language, at phone or desktop width. It never starts an instance. `npm run dev` turns it on here and in the Node engine's `npm run dev`, so with both running, open <http://localhost:4000/inspector/>.

With `EDITOR=true` as well, which `npm run dev` also sets, a journey's page has an **Edit** link and the list a **New journey** link: you change a journey in the browser and download the changed journey file, and the copy catalog when its text changed, to put in place of the files here by hand. Nothing on the server changes. Before opening a pull request, run the hosts' validation and, when what the engines draw changed, write the renderer fixtures again, as the download says.

It needs the engine's inspector too, which is off unless the engine has `INSPECTOR=true`; without it the inspector's pages say so. Both stay off by default because they show how a journey works inside, its guards and side effects included. The variable alone decides, in production as anywhere else: where it is on, anyone who can reach the renderer can open the inspector, so put it behind your own access control when only some people should.

For development, run the Node engine with `npm run dev` too, so both restart on their own, and the inspector is on in both: the engine when a journey, schema or copy file changes, and the renderer when its code or [`mapping.ts`](../../design-system/web/src/mapping.ts) changes. The engine's dev script watches the default `journeys`, `schemas` and `copy` folders, not other `JOURNEY_DIRS` or `COPY_FILES`. The renderer serves `ds.js` and `tokens.css` from the design system's `dist/` on each request, so after changing a component or a token, run `npm run build` in `design-system/web` and reload the page.

The end-to-end test makes its database on the local Postgres (`engines/postgres.sh`), or, with `POSTGRES_URL=postgres://user@host:port`, on that server with `psql`, as CI does.

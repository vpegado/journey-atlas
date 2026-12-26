# Changelog

## [0.27.0](https://github.com/vpegado/journey-atlas/compare/v0.26.0...v0.27.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* **engines:** a journey with `"tier": "golden"` must have `data`, which marks its personal and sensitive context values, and `retention`, which says how long finished and abandoned instances are kept. Write `"data": {}` when nothing in the context is about a person.
* **engines:** creating an engine now fails unless the host passes "identify", which turns sessions on, or chooses to let anyone in with "open: true" in Node and Elixir or ".open()" in Java. Pass open to keep the behaviour from before. This repository's hosts default to SESSIONS=tokens; set SESSIONS=open for the old behaviour. With sessions on, no one can reach the instances started without one: stay open until they have finished, or let them in with an "access" rule, as engines/README.md describes.
* **engines:** a journey without `startContext` takes no initial context from a client. List the paths clients send, such as `"startContext": ["mail.scenario"]`, in each journey that relies on it, and give the journey a new version.

### Features

* **engines:** compare a candidate with the current version in health and the inspector ([9f2a40e](https://github.com/vpegado/journey-atlas/commit/9f2a40e59c0a8b0657d46baa6b26dcfd3a16088a664e4c324dfa388abb6f762e)), closes [#65](https://github.com/vpegado/journey-atlas/issues/65)
* **engines:** delete or redact instances after a journey's retention time ([5461e89](https://github.com/vpegado/journey-atlas/commit/5461e894c3830ac4861cbe8e841de2000394ec5c7d3cf669d72ce078bfdd7492)), closes [#64](https://github.com/vpegado/journey-atlas/issues/64)
* **engines:** erase a person's data on request ([39a48e8](https://github.com/vpegado/journey-atlas/commit/39a48e8336a54f5348f3fcf329eaa66e45af8f35edcab799e8299455862a081c)), closes [#64](https://github.com/vpegado/journey-atlas/issues/64)
* **engines:** keep only finished instances from erasure ([53885d5](https://github.com/vpegado/journey-atlas/commit/53885d501bc3e4f7e912bd3d215956fe4497afb4a9bc09f2a28080797a7ad93b)), closes [#64](https://github.com/vpegado/journey-atlas/issues/64)
* **engines:** keep the version of deleted instances for health ([94f74b6](https://github.com/vpegado/journey-atlas/commit/94f74b660f5d4bd075c5debb1b3e30b1af7ef9e703f01334576269d527a0e3e4)), closes [#65](https://github.com/vpegado/journey-atlas/issues/65)
* **engines:** let a state call another journey and resume with its outcome ([56d95dd](https://github.com/vpegado/journey-atlas/commit/56d95ddeb93e60230d262724a12f2069dc2ce04749d26ae972f12039e8b5a2dd))
* **engines:** let people reach only their own instances with sessions ([909f31d](https://github.com/vpegado/journey-atlas/commit/909f31d1af464fa29d9565caba07ad93622f6f487d7e28d4d11c5daf4005f780))
* **engines:** limit what a client may set when it starts a journey ([7a6b323](https://github.com/vpegado/journey-atlas/commit/7a6b323166ea2d4888636101897ba6e2a653d8540ee5c3cffc5d6d2cff8d24fe))
* **engines:** mark personal and sensitive data, and send only what a step shows ([147f592](https://github.com/vpegado/journey-atlas/commit/147f592d33cda317f636a428b0667dd1a650e329de8fa53e13d03d109327ce77))
* **engines:** release a journey version to a share of people first ([ecc0927](https://github.com/vpegado/journey-atlas/commit/ecc0927c82c7c7083e8ddd45ef9315eb41c3fdc42562e5086db75bdb4aeba51b)), closes [#65](https://github.com/vpegado/journey-atlas/issues/65)
* **engines:** require golden journeys to mark personal data and say how long it is kept ([bb18ec5](https://github.com/vpegado/journey-atlas/commit/bb18ec5a04f64b927ae513584e685c8d8708bd0442dde3d11a03f87d2ed558f9)), closes [#64](https://github.com/vpegado/journey-atlas/issues/64)
* **engines:** require hosts to choose who may reach an instance ([98bc754](https://github.com/vpegado/journey-atlas/commit/98bc7541a1bdea6d39b2cedf7e84198243313dce0c19503180bdf119d61369b7))
* **engines:** sign sessions in and out from a journey ([4f068d9](https://github.com/vpegado/journey-atlas/commit/4f068d94eaee4d41c7d3db334286746657e121185026ba70d9ffceeee22dfe7b))
* **hosts:** issue session tokens and sign people in with BankID ([e40afa9](https://github.com/vpegado/journey-atlas/commit/e40afa9af262749f26190a7bf6b3491c975f3107b402094705a0d9994829b2a4))
* **hosts:** open links to journeys in the iOS and Android sample apps ([4c2a86a](https://github.com/vpegado/journey-atlas/commit/4c2a86a1f6baddaff34f7d0ecd8c8539abad7a30470348d2e4f9e460510e5ec1)), closes [#60](https://github.com/vpegado/journey-atlas/issues/60)
* **journeys:** make writing a message a journey of its own ([bd3ce3a](https://github.com/vpegado/journey-atlas/commit/bd3ce3a2d6d6d83e500d4332250468810491f828031c8f86a6bafcbdad1e2702))
* **renderer:** carry sessions and offer to sign in on web, iOS and Android ([741bb8a](https://github.com/vpegado/journey-atlas/commit/741bb8a3ead658f1459fbde6b2ed6f48349b64653a652d30f3b9a0900d9fa6d1))
* **renderer:** let a host sign people in itself, with an OpenID Connect example ([4676edb](https://github.com/vpegado/journey-atlas/commit/4676edbf106f9e72298a5a409c9dc5636cfe1c7f8a1a563a3e8367488ec85689))

## [0.26.0](https://github.com/vpegado/journey-atlas/compare/v0.25.0...v0.26.0) (2026-12-18)


### Features

* **design-system:** let a split view hold a button at the foot of its sidebar ([7e89c9a](https://github.com/vpegado/journey-atlas/commit/7e89c9adc55a884c15d18699e4efbebb62a3811c9134ed1fb4fb989e1d8e0c0f))
* **journeys:** move Sign out to the foot of the mailbox sidebar, and ask before signing out ([9c4a95d](https://github.com/vpegado/journey-atlas/commit/9c4a95d08aafaa17d685008cde0bd94f4bcf91288522d744aeaeacf193d94dac))
* **renderer:** add a dark mode to the journey inspector ([e9b89ab](https://github.com/vpegado/journey-atlas/commit/e9b89ab3bb06180427fd99d0a3ae497d6c95a1878e9ed89d82acd9bae7e6cf11))

## [0.25.0](https://github.com/vpegado/journey-atlas/compare/v0.24.0...v0.25.0) (2026-12-18)


### Features

* **engines:** give states a title, which the web renderer puts in the page title ([5327cb0](https://github.com/vpegado/journey-atlas/commit/5327cb0d98c11cb943776c53c6578054776803e978ac71e572f9c52f89dcf907))
* **engines:** let a stage say how it is entered, and list stages in the journey summary ([16ebecc](https://github.com/vpegado/journey-atlas/commit/16ebecca42c4acc72a734768dd0033fe937cb95f6c7dbe3e41c78026d7a12272))
* **journeys:** let the browser's back button leave a new message in the mailbox ([435b8ad](https://github.com/vpegado/journey-atlas/commit/435b8ad516d44b45950eb19c4543af7291da6d226476c0114c4b7a9d21221b41))
* **journeys:** make each mailbox folder a state, so the address names it ([7c125f1](https://github.com/vpegado/journey-atlas/commit/7c125f1d094a48fa6c77da47c4adaf75268b7de51d1c10e9c59d35da94e99564))
* **renderer:** let the browser's back and forward buttons move the journey ([858c10b](https://github.com/vpegado/journey-atlas/commit/858c10ba13557e102ff8721a713582d6a6aa6fb3435c91e8e363e6aea88fe8e0))
* **renderer:** move the journey by its address and by back and forward between stages ([3ca37b4](https://github.com/vpegado/journey-atlas/commit/3ca37b478ccd30a6c404b8cb8c3daaee3c954d4c0974bfa2451a820a948d991b))

## [0.24.0](https://github.com/vpegado/journey-atlas/compare/v0.23.0...v0.24.0) (2026-12-18)


### Features

* show journey instances at readable addresses, /{path}/{instance}/{stage} ([b7a2a84](https://github.com/vpegado/journey-atlas/commit/b7a2a8418762c8e88962eca06b4c4b2a5840d5aa0d0440c88ec08c6e264df750))

## [0.23.0](https://github.com/vpegado/journey-atlas/compare/v0.22.0...v0.23.0) (2026-12-15)


### Features

* add a mailbox journey, and let a journey go on to another when it ends ([4f807dc](https://github.com/vpegado/journey-atlas/commit/4f807dc54ff85e52dafc35886eaa56af8ac266e5ba88b73617b1253dd204cb3a))


### Bug Fixes

* **hosts:** recount unread messages when one is opened ([62e4cdb](https://github.com/vpegado/journey-atlas/commit/62e4cdbcdc98da042112cda02ded883930126097a144e5184ca1d8f293c4e715))


### Performance Improvements

* **node:** save events without a side effect in two round trips instead of four ([0d420ec](https://github.com/vpegado/journey-atlas/commit/0d420ec20c61aa3fa7e460134e47d02e663adf9c5920156caa59425cd932fd55))

## [0.22.0](https://github.com/vpegado/journey-atlas/compare/v0.21.0...v0.22.0) (2026-12-12)


### Features

* **engines:** serve journey files, authoring options and draft checks for the journey editor ([#51](https://github.com/vpegado/journey-atlas/issues/51)) ([eb16a89](https://github.com/vpegado/journey-atlas/commit/eb16a892665f89b5d084dff3f6b33b993f1a4ebf9336f54a9d20e5ac89dcfa54))
* **renderer:** edit a journey's states and transitions in the inspector, and download the file ([#52](https://github.com/vpegado/journey-atlas/issues/52)) ([6c4774a](https://github.com/vpegado/journey-atlas/commit/6c4774ac7198c0c179d33e2d93c65c1185b831eb06cc9d9c77bc2ce64d6908ee))
* **renderer:** edit examples and start new journeys in the journey editor, on in the web host's dev setup ([#54](https://github.com/vpegado/journey-atlas/issues/54)) ([1f5c301](https://github.com/vpegado/journey-atlas/commit/1f5c301a625380fbf4932aedbef86c51f966d6ac2b67d688aa86ee2a11aae7de))
* **renderer:** edit views and copy in the journey editor, with release-order warnings ([#53](https://github.com/vpegado/journey-atlas/issues/53)) ([b38ff80](https://github.com/vpegado/journey-atlas/commit/b38ff80e6a5a08a73125e66ec41834d20955214e1af380ea518d48f640b09354))

## [0.21.0](https://github.com/vpegado/journey-atlas/compare/v0.20.0...v0.21.0) (2026-12-12)


### Features

* **journeys:** add KYC and AML example journeys ([#48](https://github.com/vpegado/journey-atlas/issues/48)) ([c011357](https://github.com/vpegado/journey-atlas/commit/c011357cbf9d1d67d59341a9185811f5aa17e5bcbf5da68b17d504b4f122592d))

## [0.20.0](https://github.com/vpegado/journey-atlas/compare/v0.19.0...v0.20.0) (2026-12-12)


### Features

* hold back journey steps the oldest supported app cannot draw ([#44](https://github.com/vpegado/journey-atlas/issues/44)) ([b9ae102](https://github.com/vpegado/journey-atlas/commit/b9ae10299bacf49fcbafbfc879644a56cd9557533525b54e54dac5b0bc61a02f))

## [0.19.0](https://github.com/vpegado/journey-atlas/compare/v0.18.0...v0.19.0) (2026-12-12)


### Features

* **engines:** record which app asks, and count fallbacks in analytics and health ([#40](https://github.com/vpegado/journey-atlas/issues/40)) ([63ae925](https://github.com/vpegado/journey-atlas/commit/63ae925bcd66d42bf10b3e0dbc4d44aa67fcbe9543c1ee8023335304b8329c19))

## [0.18.0](https://github.com/vpegado/journey-atlas/compare/v0.17.0...v0.18.0) (2026-12-12)


### Features

* send apps a fallback step they can act on, and pause its timeout ([#37](https://github.com/vpegado/journey-atlas/issues/37)) ([ddcb818](https://github.com/vpegado/journey-atlas/commit/ddcb818cf73a87ff0953957686e26706ace1f090470454e705f034b353ab50e0))

## [0.17.0](https://github.com/vpegado/journey-atlas/compare/v0.16.0...v0.17.0) (2026-12-12)


### Features

* **engines:** draw each step in the component versions the app says it has ([#35](https://github.com/vpegado/journey-atlas/issues/35)) ([94462a3](https://github.com/vpegado/journey-atlas/commit/94462a34021a3b03abed9be891efdd70900ecdf5b58bf31ff9e977309f451d35))

## [0.16.0](https://github.com/vpegado/journey-atlas/compare/v0.15.0...v0.16.0) (2026-12-12)


### Features

* **engines:** keep every major version of a component and accept views that use any of them ([#33](https://github.com/vpegado/journey-atlas/issues/33)) ([33b2fe1](https://github.com/vpegado/journey-atlas/commit/33b2fe16de660e9f94df5a9f5216817117d9014f85cde9e13786aba9f6174d3d))

## [0.15.0](https://github.com/vpegado/journey-atlas/compare/v0.14.0...v0.15.0) (2026-12-12)


### Features

* **design-system:** read unknown enum values as a fallback and check schema changes ([#31](https://github.com/vpegado/journey-atlas/issues/31)) ([801d59d](https://github.com/vpegado/journey-atlas/commit/801d59d1afe544e0c35977918d0630c5d60b6ec52d325ea89c34425a6df26106))

## [0.14.0](https://github.com/vpegado/journey-atlas/compare/v0.13.0...v0.14.0) (2026-12-12)


### Features

* let the native journey views sit in a sheet or part of a screen ([#29](https://github.com/vpegado/journey-atlas/issues/29)) ([ab54743](https://github.com/vpegado/journey-atlas/commit/ab54743eaf03f6afe5a1f0385c9fe1e087685e8158c245ed96c6a191c5bbe4b5))

## [0.13.0](https://github.com/vpegado/journey-atlas/compare/v0.12.0...v0.13.0) (2026-12-12)


### Features

* **hosts:** add the iOS and Android sample apps ([#27](https://github.com/vpegado/journey-atlas/issues/27)) ([e792831](https://github.com/vpegado/journey-atlas/commit/e79283180b11241226361c40784611cfb1c7998a213ab99dcffb368cfc5f959f))

## [0.12.0](https://github.com/vpegado/journey-atlas/compare/v0.11.0...v0.12.0) (2026-12-11)


### Features

* recover from offline at once and reopen instances from a cache in the native renderers ([#25](https://github.com/vpegado/journey-atlas/issues/25)) ([5cfb7e3](https://github.com/vpegado/journey-atlas/commit/5cfb7e30df6b91c933c49128ebd1ba723f87b90582b331566ec0768925749a08))

## [0.11.0](https://github.com/vpegado/journey-atlas/compare/v0.10.0...v0.11.0) (2026-12-11)


### Features

* **design-system:** draw every component in SwiftUI and Compose ([#23](https://github.com/vpegado/journey-atlas/issues/23)) ([c4226df](https://github.com/vpegado/journey-atlas/commit/c4226df69cb0e8d7e7f85bd56e6ef1247b3091cf9e04e2e08cb3eae0fcda169f))

## [0.10.0](https://github.com/vpegado/journey-atlas/compare/v0.9.0...v0.10.0) (2026-12-11)


### Features

* add the iOS and Android renderer libraries ([#21](https://github.com/vpegado/journey-atlas/issues/21)) ([97b980f](https://github.com/vpegado/journey-atlas/commit/97b980fea9fecbe761ca6c8740385a4514053b32f64cb812480230893c0f3d4f))

## [0.9.0](https://github.com/vpegado/journey-atlas/compare/v0.8.0...v0.9.0) (2026-12-11)


### Features

* **design-system:** generate the tokens and component props for iOS and Android ([#19](https://github.com/vpegado/journey-atlas/issues/19)) ([03ac7a8](https://github.com/vpegado/journey-atlas/commit/03ac7a8a886894cb7ae569c786e5279e42500ee5a9777ad52142790a18193fc9))

## [0.8.0](https://github.com/vpegado/journey-atlas/compare/v0.7.0...v0.8.0) (2026-12-11)


### Features

* **engines:** let states declare example contexts of their own ([#15](https://github.com/vpegado/journey-atlas/issues/15)) ([7a7482f](https://github.com/vpegado/journey-atlas/commit/7a7482f038a1bf0dafe28db954aa1749784af7e757ee7084dc7f171cff66b68e))
* **hosts:** turn on the journey inspector in the web host's development setup ([#13](https://github.com/vpegado/journey-atlas/issues/13)) ([40591dc](https://github.com/vpegado/journey-atlas/commit/40591dce1ef581920d2ea8f1da182f5b75517f480249c52d4d001a86edc2d2cd))
* **renderer:** lay out the journey inspector as a workspace like Storybook's ([#16](https://github.com/vpegado/journey-atlas/issues/16)) ([12a882d](https://github.com/vpegado/journey-atlas/commit/12a882db7d081575eee469a3c32f40bca58090a81cdf74e8e8cfb54e1a66b3c9))

## [0.7.0](https://github.com/vpegado/journey-atlas/compare/v0.6.0...v0.7.0) (2026-12-11)


### Features

* **renderer:** draw each journey's flow chart in the inspector ([#11](https://github.com/vpegado/journey-atlas/issues/11)) ([d4325cc](https://github.com/vpegado/journey-atlas/commit/d4325ccda74ec9456797075bc2c9fd4e9522daba565c523b577fc48fae7a66c6))

## [0.6.0](https://github.com/vpegado/journey-atlas/compare/v0.5.0...v0.6.0) (2026-12-11)


### Features

* **renderer:** add the journey inspector pages ([#9](https://github.com/vpegado/journey-atlas/issues/9)) ([90cea72](https://github.com/vpegado/journey-atlas/commit/90cea72110ff7f4293368ef270581eac54fffdba6cf85e72af7021e68da5baac))

## [0.5.0](https://github.com/vpegado/journey-atlas/compare/v0.4.0...v0.5.0) (2026-12-11)


### Features

* **engines:** serve journey definitions and state previews for the inspector ([#7](https://github.com/vpegado/journey-atlas/issues/7)) ([3d65988](https://github.com/vpegado/journey-atlas/commit/3d65988ff2791202e886806321447b68fe16739506bcf9798786dcbb638e1278))

## [0.4.0](https://github.com/vpegado/journey-atlas/compare/v0.3.0...v0.4.0) (2026-12-11)


### Features

* **engines:** let journeys declare example contexts for previews ([#4](https://github.com/vpegado/journey-atlas/issues/4)) ([1030467](https://github.com/vpegado/journey-atlas/commit/103046796619f1375e145937ed8c1ea832863e4784c9917118c1f0cb11793f82))

## [0.3.0](https://github.com/vpegado/journey-atlas/compare/v0.2.0...v0.3.0) (2026-12-11)


### Features

* **engines:** let a transition skip the required-field check ([2b0f643](https://github.com/vpegado/journey-atlas/commit/2b0f64378b447426eb2c4844ffb93abb16b9f60caf1c98f238c63138f633bf86))

## [0.2.0](https://github.com/vpegado/journey-atlas/compare/v0.1.0...v0.2.0) (2026-12-11)


### Features

* **renderer:** make the web renderer a package projects install ([57dbdc3](https://github.com/vpegado/journey-atlas/commit/57dbdc3a44d2a63f6168ad6714d1326efaeeffbd38a3911dfe0ce294bcfe39be))

# Changelog

## [1.2.0](https://github.com/LuigiDavideMicca/borgo/compare/v1.1.0...v1.2.0) (2026-12-06)


### Features

* a cached page in more than one language keeps a copy for each ([8ac0afe](https://github.com/LuigiDavideMicca/borgo/commit/8ac0afeb99f0a450dd3731c6d19491545711f809))
* notFound(), a loader's answer for an address that names nothing ([c63a825](https://github.com/LuigiDavideMicca/borgo/commit/c63a82557f04d96d182d07da9749f2e480f5ce3b))
* the csrf cookie is issued to a browser with a use for it, and a form from another origin is refused without one ([24e2079](https://github.com/LuigiDavideMicca/borgo/commit/24e20796135adb903ad8594fc4604bb894f10045))


### Bug Fixes

* the bin of the two packages is named as npm writes it ([d7e1299](https://github.com/LuigiDavideMicca/borgo/commit/d7e129927f10dba3b4cce4149076601fdc02521a))
* what a review of the 1.2 branch found, before it is released ([5f3feba](https://github.com/LuigiDavideMicca/borgo/commit/5f3feba3cb90203d66a9303f36060ddef552ed5c))

## [1.1.0](https://github.com/LuigiDavideMicca/borgo/compare/v1.0.0...v1.1.0) (2026-12-05)


### Features

* a page that throws keeps its layout, and the browser side says what failed ([d6c63bd](https://github.com/LuigiDavideMicca/borgo/commit/d6c63bd8cde1ed55d9350931eee0b2543cfd0630))
* a tab opened before a deploy loads the next page whole ([6f25567](https://github.com/LuigiDavideMicca/borgo/commit/6f2556763c3396d175a45e7812b55eefdd6ecd1c))
* an opener policy on every response, and HSTS and Permissions-Policy the operator can say ([26df833](https://github.com/LuigiDavideMicca/borgo/commit/26df8336c4e51c0d106e758e777e94ecb391ff89))
* BindValid and Invalid, one shape for a form that is wrong ([c9fa9c8](https://github.com/LuigiDavideMicca/borgo/commit/c9fa9c8dc8048ed34043fc5336c9771003f150ef))
* BORGO_HOST chooses the interface the public port listens on ([ab094e9](https://github.com/LuigiDavideMicca/borgo/commit/ab094e98540c6fc816ae9c25133ed4111e7ab969))
* head.links, for a page's canonical address and its other languages ([eff08c8](https://github.com/LuigiDavideMicca/borgo/commit/eff08c827bbe0862e62f81030026662f19846f0d))
* helpers for the tests of an app ([446baa5](https://github.com/LuigiDavideMicca/borgo/commit/446baa5f8c36fbf7baf9638cbf4e0f16350b32d3))
* once() for what the loaders of a request share, and head is told the layouts ([6bc08da](https://github.com/LuigiDavideMicca/borgo/commit/6bc08da21024298eaaefce8c634b095fc85efd08))
* onServerError, for what fails while a page is rendered ([3804608](https://github.com/LuigiDavideMicca/borgo/commit/3804608d8690cb81fff492119ad1deb39c9c5a64))


### Bug Fixes

* a range conditioned on a date gets the whole file, and /readyz is reserved ([9416b23](https://github.com/LuigiDavideMicca/borgo/commit/9416b2366276a1f06d13c42540527cb5a4709082))
* a rewritten address with no page of its own revalidates in place ([0a6d8e6](https://github.com/LuigiDavideMicca/borgo/commit/0a6d8e667a4f3dc2ec72027a577575f13e65dbf5))
* what an independent verifier broke in 1.1 before it shipped ([cd156cd](https://github.com/LuigiDavideMicca/borgo/commit/cd156cd999b97b352acf48d34922870e7b1ea372))

## [1.0.0](https://github.com/LuigiDavideMicca/borgo/compare/v0.30.0...v1.0.0) (2026-12-04)


### ⚠ BREAKING CHANGES

* `CSRF_COOKIE` and `browserEnv` are no longer exported from "borgo-framework". An app that imported CSRF_COOKIE reads the token with csrfCookieValue(document.cookie); browserEnv was only ever imported by generated code, which a build rewrites.

### Features

* a layout can have a loader ([f53874e](https://github.com/LuigiDavideMicca/borgo/commit/f53874ed15eb8bab3f6145e8d90bc0458cf537e8))
* api() in the browser, the typed client where a page calls the api itself ([c8db34e](https://github.com/LuigiDavideMicca/borgo/commit/c8db34e53c2cbf23b506d496d9c53401b6539f21))
* ApiError.json(), what the api wrote with its refusal ([988af76](https://github.com/LuigiDavideMicca/borgo/commit/988af761f77e19a90104d5e09956b49f21280a44))
* navigate() and revalidate(), what the runtime already did for a link ([ed3e320](https://github.com/LuigiDavideMicca/borgo/commit/ed3e320d2ec6683a88f58b1c235c55d6af03c789))
* subscribe says when it joined, and a handler's exception is the page's again ([1e0e8b2](https://github.com/LuigiDavideMicca/borgo/commit/1e0e8b205cfc0b4cb4ed1d0a740e638eb03a9562))
* the root entry holds what an app writes by hand, and nothing else ([4264ce7](https://github.com/LuigiDavideMicca/borgo/commit/4264ce7b34a39a779fe0c4dfae46574b984eeed4))


### Bug Fixes

* a bare "#" link is left to the browser ([1bc8dce](https://github.com/LuigiDavideMicca/borgo/commit/1bc8dcef5f3b674bceb1fd459c14b2ce385233b1))
* a page is stripped of its server code wherever the app directory is named from ([5a0f1cf](https://github.com/LuigiDavideMicca/borgo/commit/5a0f1cf1093055f3661b7e9789b6c5fbd1daddb9))
* a rewritten page hydrates as the page that was rendered ([1fce36d](https://github.com/LuigiDavideMicca/borgo/commit/1fce36d527e52ddb862cfca6528a171f1a0b0780))
* **dev:** children are stopped from the first moment, and the watcher's error is said ([c3675a8](https://github.com/LuigiDavideMicca/borgo/commit/c3675a8c450348744504bcab1371c88a4a1d0887))
* **dev:** the session lock is taken, not checked and then written ([207a481](https://github.com/LuigiDavideMicca/borgo/commit/207a481aae62b86b74c2c0210beaf0014d9c3482))
* subscribe spreads its reconnects ([b2424c2](https://github.com/LuigiDavideMicca/borgo/commit/b2424c295c7cf8ff366855647363f50b09703bd9))
* what waits for a closed socket is bounded, and a page that cannot hydrate says so ([9eb3ecb](https://github.com/LuigiDavideMicca/borgo/commit/9eb3ecb16e426a678e71f97f6ffb7510e598ea0e))

## [0.30.0](https://github.com/LuigiDavideMicca/borgo/compare/v0.22.1...v0.30.0) (2026-10-26)


### Features

* //borgo:export, the typed bridge from TypeScript to Go ([f59abcd](https://github.com/LuigiDavideMicca/borgo/commit/f59abcd513eaa38082294265133e23823ceaf03d))
* borgo.With, borgo.Value and borgo.Forward, and ctx.locals ([f5aa31b](https://github.com/LuigiDavideMicca/borgo/commit/f5aa31b56bc7cb7c76d37133b21e790e660be165))
* loaders and actions receive the session go verified ([cae05bb](https://github.com/LuigiDavideMicca/borgo/commit/cae05bbecd1eb4914141b03587c6a95c53a573a3))
* middleware.ts guards all three doors of a page ([1ec1dd2](https://github.com/LuigiDavideMicca/borgo/commit/1ec1dd2384c0f8f9eca7ffcb60d32434e2a73a9d))


### Bug Fixes

* a .go save in borgo dev reloads the browser again ([6f779cb](https://github.com/LuigiDavideMicca/borgo/commit/6f779cb7b8f8de0efaf22458b971367c4ccea28f))
* a file the front refused was served by the render service ([c6decdc](https://github.com/LuigiDavideMicca/borgo/commit/c6decdc1aa3a266d7d122061936caab4b4ee8b01))
* a head request no longer calls a page empty ([4a6fda6](https://github.com/LuigiDavideMicca/borgo/commit/4a6fda6e67dab8934e4b038df0ff8c0b8c3092f8))
* a lock's pid read after its holder died names someone else ([0674341](https://github.com/LuigiDavideMicca/borgo/commit/0674341e77748b8d3389cd208099a50fcd55c2c8))
* a restart dev asked for is not a crash, and go gets only its half ([1f66b31](https://github.com/LuigiDavideMicca/borgo/commit/1f66b31a8907cdf4f288468684f8997e947a3287))
* a stale build lock nothing can remove is given up on in time ([002fe78](https://github.com/LuigiDavideMicca/borgo/commit/002fe78313fcdee51d9eed1defca8ae913e23ae8))
* an app type named like borgo's keeps its name ([46ea8a5](https://github.com/LuigiDavideMicca/borgo/commit/46ea8a5be4c672e4c50ce448903c12f0c84dd0c2))
* back and forward restore the position the page had when it was left ([60ab44f](https://github.com/LuigiDavideMicca/borgo/commit/60ab44fb3142ff15c9a5ac505fe87d9e7dc4c0e1))
* borgo dev's watcher honours the app's .gitignore, as it promised ([1f5c872](https://github.com/LuigiDavideMicca/borgo/commit/1f5c8720a66e4b77cfd52cad3e1a23e9b2fa6a2c))
* borgo export publishes no page api/middleware.go guards, and any app's 404 ([6ee9a91](https://github.com/LuigiDavideMicca/borgo/commit/6ee9a91cc86e3b1de61e9de97aea642ee60b87d1))
* borgo start lets requests in flight finish, and serves its fresh build ([cb32eaf](https://github.com/LuigiDavideMicca/borgo/commit/cb32eaf2e16036e646b2a10444a0aac8cae0aab1))
* close the findings of the phase 7 verifier ([38ef156](https://github.com/LuigiDavideMicca/borgo/commit/38ef156dbd52b09e654fc99d3f6475b824bef2f6))
* fast refresh reads a division after ++ as one, and the docs say 0.30 ([e186480](https://github.com/LuigiDavideMicca/borgo/commit/e186480a1587eac198654c6905ce04547cc2c4d2))
* one asset build per directory at a time (F10) ([5514979](https://github.com/LuigiDavideMicca/borgo/commit/5514979c47bbfcb698c3f31155d54c39e70c32fb))
* the findings of the phase verifier ([382bc6c](https://github.com/LuigiDavideMicca/borgo/commit/382bc6ceb75518e74340ade7ee6a31dbcb2c74f1))
* the phase 2 verifier's findings, and the page that documents the phase ([105b8e7](https://github.com/LuigiDavideMicca/borgo/commit/105b8e7f2c21b1c51f3c0e6dff2f4c681a74774b))
* the typed client follows no redirect and sends the path it was given ([72f5a4d](https://github.com/LuigiDavideMicca/borgo/commit/72f5a4d2197ebfd7aa47cf5a9a682acbce109a21))
* two borgo apps on one machine no longer answer each other's pages 403 ([376cfa6](https://github.com/LuigiDavideMicca/borgo/commit/376cfa6d0a04ee0bf43938bb405a1868714f8189))
* what the page cache keys on and what a shared render is told ([a6854c6](https://github.com/LuigiDavideMicca/borgo/commit/a6854c6b462e34664ddc93d2ae4d4095ad0beb74))
* what the verifier of S11-S12 found ([24510ec](https://github.com/LuigiDavideMicca/borgo/commit/24510ec0993f819094f00bb11917369238692377))
* what the verifier of S5-S8 found, the guard bypass first ([5d240b7](https://github.com/LuigiDavideMicca/borgo/commit/5d240b7727b14c529bd4eed3ccb97ae7d86b01c9))
* what the verifier of S9-S10 and the guard fix found ([d198765](https://github.com/LuigiDavideMicca/borgo/commit/d19876581e0f2035377e178a5f4cd958a8ee632f))

## [0.22.1](https://github.com/LuigiDavideMicca/borgo/compare/v0.22.0...v0.22.1) (2026-09-11)


### Bug Fixes

* **dev:** one session per directory, a watcher that skips the app's own files ([093ecca](https://github.com/LuigiDavideMicca/borgo/commit/093ecca072cf69247a2a2444355bc181886e41a4))
* **test:** the csrf suite declares the origin its urls live on ([dc979f1](https://github.com/LuigiDavideMicca/borgo/commit/dc979f136a498bf4f6060f6ebcd8f062af860a4c))

## [0.22.0](https://github.com/LuigiDavideMicca/borgo/compare/v0.21.0...v0.22.0) (2026-09-11)


### ⚠ BREAKING CHANGES

* borgo now requires go >= 1.27. `bunx borgo doctor` names the version and the install link on an older machine.
* **deps:** scaffolded apps now declare typescript ^7.0.2 in their devDependencies. Apps generated by older create-borgo keep 5.9 and keep working; borgo itself never runs their tsc.
* borgo now requires bun >= 1.4.0. On an older bun, `bunx borgo doctor` names the version and the one-line upgrade.
* borgo now requires bun >= 1.3.14. On an older bun, `bunx borgo doctor` names the version and the one-line upgrade.

### Features

* @/ imports are the default, guarded exactly like the climb they replace ([c8015d9](https://github.com/LuigiDavideMicca/borgo/commit/c8015d96902d250f0629018155abbe6b0d48c4bd))
* **env:** the app's environment, declared once and refused at boot ([7c2df2d](https://github.com/LuigiDavideMicca/borgo/commit/7c2df2d61588bf62d504a743aa5f46acfc418522))
* **export:** a revalidate page is skipped by name - it asked for a server ([21fbed3](https://github.com/LuigiDavideMicca/borgo/commit/21fbed354ffa06f86d850aee03b6f12c7a0e7d4d))
* **isr:** copies survive a restart, and every replay re-mints its csp nonce ([309b83d](https://github.com/LuigiDavideMicca/borgo/commit/309b83db30103cf2d954fe0c737f60c83ef63d04))
* **isr:** the grammar, the guard and the bounded cache - the pure core first ([dfbb372](https://github.com/LuigiDavideMicca/borgo/commit/dfbb37253c79fcc2e4b03c0bffe28c3b0f9a18bb))
* **isr:** the orchestrator, the wiring, and borgo.Revalidate on the channel that already exists ([fe05e9b](https://github.com/LuigiDavideMicca/borgo/commit/fe05e9b10965061280736f32fa038dd8797e545b))
* the dev refresh transform is bun's own, and babel leaves the tree ([c374575](https://github.com/LuigiDavideMicca/borgo/commit/c3745752abb67427b3413444f7cff0612aff98c0))


### Bug Fixes

* a stale if-range survives bun 1.4's own slicer ([c1af84a](https://github.com/LuigiDavideMicca/borgo/commit/c1af84a0dc3f4334051433e735761640fc2bffcc))
* **doctor:** a second bun in ~/.bun is checked, because bin shims run it ([0115bcd](https://github.com/LuigiDavideMicca/borgo/commit/0115bcda4894ea8a1a84c12d40e5d3769d47d4c7))
* **env:** the default keeps the contract it was skipping ([dd23877](https://github.com/LuigiDavideMicca/borgo/commit/dd23877fe55b4502c91a73605d5f2477c8b20403))
* **env:** the schema travels on a file, debugging travels on stdout ([8c0e3c8](https://github.com/LuigiDavideMicca/borgo/commit/8c0e3c8b6ccb5bd40804294132496031b4f2ec0c))
* **isr:** a refused page renders for its visitor, once-per-window, and a ([ca0838f](https://github.com/LuigiDavideMicca/borgo/commit/ca0838f0e55f8643c261f4e51d197fcda25be022))
* **isr:** an invalidation dooms the render in flight instead of losing to it ([4eeb4ba](https://github.com/LuigiDavideMicca/borgo/commit/4eeb4ba6a032603f382bc3ae5498da7ef5f3112e))
* **isr:** the invalidation matches what it says - the starred base, both spellings ([fad143f](https://github.com/LuigiDavideMicca/borgo/commit/fad143f46c23ec0410d2227fb312cbef3f84fafe))
* **refresh:** export default memo() is registered, not remounted ([0432a44](https://github.com/LuigiDavideMicca/borgo/commit/0432a44d7b0330e78ebd3ded50060c79526dc982))
* **refresh:** only react's own memo and forwardRef register, aliases included ([9ea5eac](https://github.com/LuigiDavideMicca/borgo/commit/9ea5eac390b57626d71bf8b7cbf13badbe136df4))
* **refresh:** the post-bundle passes stop reading strings as code ([50a4a86](https://github.com/LuigiDavideMicca/borgo/commit/50a4a863d751993ee5b42a7758c384ff6a4ce2f7))
* **start:** an empty NODE_ENV must not re-exec forever ([e80d38e](https://github.com/LuigiDavideMicca/borgo/commit/e80d38e2e276a1de65acf5ef7e128182b92863a7))
* **start:** the NODE_ENV default rides the launch environment - module code is too late ([078c0ef](https://github.com/LuigiDavideMicca/borgo/commit/078c0efcaaf027f1d49a1c46b839a1195c8ea348))
* the bun floor borgo declares is the one it proves ([4b8ffeb](https://github.com/LuigiDavideMicca/borgo/commit/4b8ffebe976f9a9f27d5bf8fff977fad07619a1b))
* the floor moves to bun 1.4.0, and the release pays for it once ([7eb586c](https://github.com/LuigiDavideMicca/borgo/commit/7eb586c04265b10da5357a8f9535472a49756571))
* the go floor moves to 1.27, the toolchain the release is verified against ([61a22ec](https://github.com/LuigiDavideMicca/borgo/commit/61a22eca1965da0918f3f02717781aa38745f39a))
* the second hunt's first wave - the env wall, the blind mask, one spelling per path ([cf3e1f6](https://github.com/LuigiDavideMicca/borgo/commit/cf3e1f608df7c08674adc7e3d74b85342fca51a2))
* the second hunt's last wave - every finding closed, none parked ([dca9d19](https://github.com/LuigiDavideMicca/borgo/commit/dca9d198744eea6c79b3fecc38245baae38b5e92))


### Performance Improvements

* **routing:** a route outranks an extension-less file, and pages stop paying its stat ([2ea2bc0](https://github.com/LuigiDavideMicca/borgo/commit/2ea2bc05b93212e0e2658816ea6af1955fcd067e))
* **ssr:** documents share a pool of gzip streams, +7% at c=50 and +20% at c=10 ([453811a](https://github.com/LuigiDavideMicca/borgo/commit/453811aaa08bf5d3d2daa2e10695181fd7099b71))
* **ssr:** production loads production react, +36% on the bench ssr page ([913f050](https://github.com/LuigiDavideMicca/borgo/commit/913f0508ab516c83cf0d4f8bcf1f618183c49b1c))
* **static:** the indexed path stats without holding the event loop, +14% ([9666fd5](https://github.com/LuigiDavideMicca/borgo/commit/9666fd51ba8977e042ced4a3539079342e7ff8b6))


### Build System

* **deps:** typescript 7, and the two places 5.9 was letting slide ([5207917](https://github.com/LuigiDavideMicca/borgo/commit/520791791239c3c442984a75f2fed8e9730fce92))

## [0.21.0](https://github.com/LuigiDavideMicca/borgo/compare/v0.20.1...v0.21.0) (2026-08-24)


### ⚠ BREAKING CHANGES

* a build whose emitted bundles reference a file beside their own source now fails instead of warning. No app in examples/, e2e/ or create-borgo uses the channel, and examples/tasks reports 0 faults over 24 bundles.
* **borgogen:** request types are renamed to <Name>$Request and their fields are optional and nullable. A caller that constructed a request object with every field set still compiles; one that declared a variable of the old type name does not.
* the body limit counted a header, so not declaring one removed it
* borgo's own errors on /api went out without borgo's headers
* BORGO_DEV=0 turned dev mode on, and four switches beside it
* BORGO_CSRF=true turned off the check it names
* an unsigned cookie could authenticate, and the two halves disagreed
* prefix the two unprefixed env vars
* **ts:** freeze the typescript api for 1.0
* **go:** freeze the go api for 1.0 and flush sse headers on open

### Features

* **build:** name a reference only a case-insensitive filesystem forgives ([72a2f4c](https://github.com/LuigiDavideMicca/borgo/commit/72a2f4c5f916a0e1089d116ab9d7706170e07656))
* **build:** name a relative import only a case-insensitive filesystem resolves ([143a06e](https://github.com/LuigiDavideMicca/borgo/commit/143a06e7a09d950fa533d7c1359364f9a9e94ed8))
* **build:** name the url an emitted bundle asks for and the server does not have ([e40be2e](https://github.com/LuigiDavideMicca/borgo/commit/e40be2eb2cd8f6e246c625e445a242ffc96b2ad3))
* doctor checks versions, docker, permissions, disk and the bun shim ([70ca753](https://github.com/LuigiDavideMicca/borgo/commit/70ca753c6fde3b3542c1637c9ce949da8c982761))
* **go:** freeze the go api for 1.0 and flush sse headers on open ([8272431](https://github.com/LuigiDavideMicca/borgo/commit/82724318cacaa6b17b0172f0acbb31daa7f65ef1))
* **ts:** freeze the typescript api for 1.0 ([7376032](https://github.com/LuigiDavideMicca/borgo/commit/73760328220d1dbba6f38d15c3101973bdfecd10))


### Bug Fixes

* a 304 could tell a browser to keep bytes that were gone ([326c40c](https://github.com/LuigiDavideMicca/borgo/commit/326c40caaa77444d8736941e7210b98261ff44f7))
* a BORGO_PARENT_PID that is not the parent is said at boot, not discovered from an orphan ([5d87a93](https://github.com/LuigiDavideMicca/borgo/commit/5d87a93e660597ea067318831d2094aea147ef22))
* a fatal generator crash, a wedged upstream, and a spliced download ([2ed6631](https://github.com/LuigiDavideMicca/borgo/commit/2ed6631052cf66650d37a1096c9f8002cffc6de7))
* a file referenced beside its own source is refused, and no document carries this machine's path ([e77bb34](https://github.com/LuigiDavideMicca/borgo/commit/e77bb34a8fa3db92466b7c14a2717b0f08bb0ee3))
* a killed doctor left a probe file, and it was not inert ([d070fb2](https://github.com/LuigiDavideMicca/borgo/commit/d070fb255fd216add5260c9aff50bf95b5498b45))
* a refused websocket handshake named the wrong cause, to nobody ([fb4e107](https://github.com/LuigiDavideMicca/borgo/commit/fb4e107c50550162d9788a320c23ace0d8bd2cc2))
* a stream held warm below bun's timer floor was cut before its first sweep ([a64b712](https://github.com/LuigiDavideMicca/borgo/commit/a64b7125e5c99ee89a95121cc9133ed0b80f0cb9))
* a topic the relay cannot carry now fails at the call site ([36a7d37](https://github.com/LuigiDavideMicca/borgo/commit/36a7d372b0d7fa3911e3bbc19484d3a0bebe83b5))
* a websocket refused for its origin now says so, once, instead of being redialled forever ([7f99684](https://github.com/LuigiDavideMicca/borgo/commit/7f99684c020d7ec5cbaa134c9870cd7a9f2e9e36))
* an exported page carried a token minted for one request ([d8e5d40](https://github.com/LuigiDavideMicca/borgo/commit/d8e5d4031997ee14c055bcaf958d24124504a7dc))
* an unsafe /api request was proxied without any csrf check ([517a8fb](https://github.com/LuigiDavideMicca/borgo/commit/517a8fb55b7cfda1b23f77cfaced29511b99739b))
* an unsigned cookie could authenticate, and the two halves disagreed ([0fff5de](https://github.com/LuigiDavideMicca/borgo/commit/0fff5dec00261df04eff3859ff3b1e991c2763be))
* borgo start raises its own in-flight request cap ([c0700b2](https://github.com/LuigiDavideMicca/borgo/commit/c0700b2882dc28df665e2ccc64b661a4a29acffb))
* borgo start rebuilt in silence, and said the wrong thing when it spoke ([ff13b0c](https://github.com/LuigiDavideMicca/borgo/commit/ff13b0c74620eea4058f09be4ffbe07b92a29d60))
* BORGO_CSRF=true turned off the check it names ([5da4a19](https://github.com/LuigiDavideMicca/borgo/commit/5da4a1915e09bdfa1166f909caf7c635ef08b6b2))
* BORGO_DEV=0 turned dev mode on, and four switches beside it ([4b9d3e6](https://github.com/LuigiDavideMicca/borgo/commit/4b9d3e600573417ab00ccc54cf2eab31074fd6e0))
* borgo's own errors on /api went out without borgo's headers ([50ab128](https://github.com/LuigiDavideMicca/borgo/commit/50ab128dffa4ecff0508b1dc1113beaeee3660c1))
* **borgogen:** a request type promised fields the decoder never requires ([47d0761](https://github.com/LuigiDavideMicca/borgo/commit/47d07613bdfbf2209b1c815dd34bd5c3cfd5f23d))
* **compress:** measure whether the filesystem folds case instead of guessing the platform ([3741b03](https://github.com/LuigiDavideMicca/borgo/commit/3741b03703f9d93077197dbe9fd1698fd11146ee))
* **compress:** stop precompressing what serveAsset will never serve ([0784e74](https://github.com/LuigiDavideMicca/borgo/commit/0784e7447b51295e01145351b51f41009e4ff8c7))
* deploy init wrote a live signing key into a file nothing ignored ([68b6db5](https://github.com/LuigiDavideMicca/borgo/commit/68b6db5746a503e2815f36f25da2cce7b79db1b5))
* doctor claimed more than it had checked, and died on the thing it diagnoses ([b82ede4](https://github.com/LuigiDavideMicca/borgo/commit/b82ede4d37addeed3145faa958404c977a5d14e8))
* drive tailwind through the postcss plugin so no postinstall is blocked ([43f59b1](https://github.com/LuigiDavideMicca/borgo/commit/43f59b1c7eeffc66ff9dfc9ee906d8fc7c6f1479))
* **export:** dist/site adopts the dot-directory rule borgo start now enforces ([522789e](https://github.com/LuigiDavideMicca/borgo/commit/522789eeed22bdcaf3e713df13bcc0fec490d819))
* **export:** dist/site no longer ships what borgo start refuses to serve ([37f5d4e](https://github.com/LuigiDavideMicca/borgo/commit/37f5d4ea458357c47e8df0a8b869f8d3aee4c60f))
* one 40-byte GET held a connection until the process restarted ([4cdbfaf](https://github.com/LuigiDavideMicca/borgo/commit/4cdbfaf7e9ba75af199570924feea8038e050396))
* production assets shipped with no cache-control at all ([2faf652](https://github.com/LuigiDavideMicca/borgo/commit/2faf6522d3ddc43dd73ef7b1d1b01dfcdfa2658f))
* raise the front server's in-flight request cap ([9d2ad80](https://github.com/LuigiDavideMicca/borgo/commit/9d2ad80148c5f4d59b1bf769bc6f9d781f0cdc33))
* serve the compressed sibling an asset actually has ([8e4dd6f](https://github.com/LuigiDavideMicca/borgo/commit/8e4dd6f25593450037b7bcc91b9b169ef1820aee))
* the asset validator promised a strength it never had ([502a015](https://github.com/LuigiDavideMicca/borgo/commit/502a015fd1cba84b749002db3e31e1a99290f301))
* the body limit counted a header, so not declaring one removed it ([2978ee1](https://github.com/LuigiDavideMicca/borgo/commit/2978ee1b5ce0d6128de7e8efeb45b1448ab24b86))
* the build called things finished that it had not verified ([930379c](https://github.com/LuigiDavideMicca/borgo/commit/930379cdd0478838387f42a4acf27222edf61527))
* the Caddyfile we print opened a real ACME order in the operator's name ([6fd65fc](https://github.com/LuigiDavideMicca/borgo/commit/6fd65fceb62570dce45ee0be0a5a1c38bad1686c))
* the front server probes its parent before opening the port ([94b8e7e](https://github.com/LuigiDavideMicca/borgo/commit/94b8e7eaaf0af8ef3d49e6c5ed1edeac82a0732f))
* the front server, the build, and every doc claim the code denied ([a1932e8](https://github.com/LuigiDavideMicca/borgo/commit/a1932e8b65783b8b86d08a20b0a48e3825cf18f1))
* the front server's parent watch was wrong in both directions at once ([4bf68da](https://github.com/LuigiDavideMicca/borgo/commit/4bf68da01a85f0e9fc8e80705700771310c235f6))
* the last two parent watches read a corpse as alive and a live parent as dead ([3144995](https://github.com/LuigiDavideMicca/borgo/commit/3144995ef8acca8c12d3b990e44dc3709fff6e4a))
* the props carried this machine's path past the redaction, and dot-directories were still served ([d819038](https://github.com/LuigiDavideMicca/borgo/commit/d819038e5ec4583118b201ee9bfbd885f6ad9dfd))
* the second audit wave, and the regressions the first one caused ([c8dac83](https://github.com/LuigiDavideMicca/borgo/commit/c8dac8350cfed629c6803550a4f851abe6a2d5a2))
* the third pass, and the guards that failed open ([7880f3c](https://github.com/LuigiDavideMicca/borgo/commit/7880f3c2b2e7a0355c61fc931bff2d5979e25dc2))
* the three residues the build round left behind ([8431765](https://github.com/LuigiDavideMicca/borgo/commit/8431765f6aaa931973a15e85a8f74ffd490f1fd2))
* three ways the suite passed on windows and could not pass on linux ([ffe075b](https://github.com/LuigiDavideMicca/borgo/commit/ffe075ba151ca6d2f3bee6b9996e76fd8cff2aec))
* two commands left behind what they had made to work with ([bfaa0b4](https://github.com/LuigiDavideMicca/borgo/commit/bfaa0b4b63523b23f49ed3699b2939619ae39234))


### Performance Improvements

* the entry bundle could not be cached, so every navigation paid for it ([b2af5aa](https://github.com/LuigiDavideMicca/borgo/commit/b2af5aa0f454c1675424e14c34028edca806e73f))


### Code Refactoring

* prefix the two unprefixed env vars ([0f6931e](https://github.com/LuigiDavideMicca/borgo/commit/0f6931e1c5af8d5c6d78a2fafa86113aac3b1319))

## [0.20.1](https://github.com/LuigiDavideMicca/borgo/compare/v0.20.0...v0.20.1) (2026-07-31)


### Features

* borgo pwa init writes the manifest and service worker instead of describing them ([88e9464](https://github.com/LuigiDavideMicca/borgo/commit/88e946491cf3c81f1b673f7d995d2eb29b22fb15))


### Bug Fixes

* an unnameable chunk gets a url-safe filename instead of literal brackets ([5d5590d](https://github.com/LuigiDavideMicca/borgo/commit/5d5590d8b263475afd0533fdd803e6c1e7f2e416))

## [0.20.0](https://github.com/LuigiDavideMicca/borgo/compare/v0.11.0...v0.20.0) (2026-07-31)


### Features

* api client accepts an opt-in per-call timeout ([d514e2b](https://github.com/LuigiDavideMicca/borgo/commit/d514e2b96f117ff0d9fe89485a16b36e79408f3e))
* enhanced form actions submit over fetch and keep the scroll position ([df38c43](https://github.com/LuigiDavideMicca/borgo/commit/df38c43b5e30b9224907ecd14ed2569baa511382))
* opt-in tailwind v4 pipeline behind the --tailwind flag ([2d2f725](https://github.com/LuigiDavideMicca/borgo/commit/2d2f7253136eaeffb990325b042dbcb304ed0dc1))
* pwa mechanics - precache manifest, no-cache service worker, guarded registration helper ([061b155](https://github.com/LuigiDavideMicca/borgo/commit/061b15526ad020ce588eae58e272807994ce495c))
* ship production security headers, csp included ([2c7ce07](https://github.com/LuigiDavideMicca/borgo/commit/2c7ce070d1a11a4bcc79c352ddabefbcec2bd9fa))


### Bug Fixes

* a channel closed during its reconnect backoff stays closed ([015899a](https://github.com/LuigiDavideMicca/borgo/commit/015899aedb9a77ff5c97f451d1ad85be03152462))
* a client that hangs up mid-body no longer buys a 500 render ([425d740](https://github.com/LuigiDavideMicca/borgo/commit/425d7402de87bb04165eb44d75363bd34c17e818))
* a connection header the client malformed no longer answers /api with a document ([2b6dd02](https://github.com/LuigiDavideMicca/borgo/commit/2b6dd02467904f2cec118648138fd1334b80772d))
* a deadline that fires under arriving headers answers 504, not an empty 200 ([16238ee](https://github.com/LuigiDavideMicca/borgo/commit/16238eeb05fc3f0fd5837383093740eb21b73f42))
* a document typed TEXT/HTML is still a document to the csp and to the runtime ([9ec71bb](https://github.com/LuigiDavideMicca/borgo/commit/9ec71bb9540840d991a8bd3015cc8dfdae97c15d))
* a dot-segment prerender param no longer writes the page outside dist/site ([5d4cd0e](https://github.com/LuigiDavideMicca/borgo/commit/5d4cd0e6414f5071fd906d675cee07c3a95c9d68))
* a failed prefetch import no longer surfaces as an unhandled rejection ([649da0b](https://github.com/LuigiDavideMicca/borgo/commit/649da0b15e25a460efb58d43ee358f15d7434a1a))
* a form with a submit in flight swallows re-entrant submits ([2cfbecf](https://github.com/LuigiDavideMicca/borgo/commit/2cfbecfb94712265eaeda796e20d3aef3010d63c))
* a head no longer answers content-length zero for a body it never measured ([1162f80](https://github.com/LuigiDavideMicca/borgo/commit/1162f8074f026c2ee86143334f55a1e8acf6a649))
* a head on an asset reports the length a get would return, not zero ([11b5465](https://github.com/LuigiDavideMicca/borgo/commit/11b54650403210bfcc09d0416f29d042742d8806))
* a link to the current page replaces its history entry instead of doubling it ([27414be](https://github.com/LuigiDavideMicca/borgo/commit/27414be927e83a824f9101faa0434e0a3ed4e95b))
* a missing pages/ dir fails with a framework message instead of a bare enoent ([03fa5b1](https://github.com/LuigiDavideMicca/borgo/commit/03fa5b1e924a668e388f4869f669619cc1b61fc2))
* a range whose validator no longer matches gets the whole file, not a splice ([10235a4](https://github.com/LuigiDavideMicca/borgo/commit/10235a40647a22d67e69d932d6bda75b55621677))
* a repeated content-length no longer costs the proxy its retry ([8334bfa](https://github.com/LuigiDavideMicca/borgo/commit/8334bfa63cf9edc59708c8fa89782392aa48bdd4))
* a stale if-range answer states the content type its stream cannot carry ([270347f](https://github.com/LuigiDavideMicca/borgo/commit/270347fb6dc061fdd7be26aba77c627015a95691))
* a torn watcher read no longer double-builds and double-reloads the api ([b4c3798](https://github.com/LuigiDavideMicca/borgo/commit/b4c379806b66def38ea703c234a921ae4209bdd7))
* a tossed duplicate cookie cannot survive the post-action jar rebuild ([6e3692a](https://github.com/LuigiDavideMicca/borgo/commit/6e3692a5adb135dd55f9c67288451bc4ce153a08))
* an asset whose precompressed sibling vanished degrades instead of failing ([8a074ee](https://github.com/LuigiDavideMicca/borgo/commit/8a074ee3334ec9eebf2d888e0be73a8fd32f573c))
* an upstream 101 becomes a 502 instead of a desynchronised client ([890369e](https://github.com/LuigiDavideMicca/borgo/commit/890369efd4caf35d724f17d2ce7a38602db80682))
* api client caps error bodies, drops empty query values, names the route on bad json ([3847050](https://github.com/LuigiDavideMicca/borgo/commit/3847050343a10513cee35fc9f1bd7fd0909c6b86))
* api client rejects a route key with no method ([54fc8e2](https://github.com/LuigiDavideMicca/borgo/commit/54fc8e262a6e8f63c8d1a5071f776af97859134e))
* attach the dev channel before the no-route bail so unrouted pages hot-reload ([62952b7](https://github.com/LuigiDavideMicca/borgo/commit/62952b7de531bef3154441f79954d04853a03502))
* block ntfs stream aliases on windows asset paths, allow header on the json 405 ([3a9aca0](https://github.com/LuigiDavideMicca/borgo/commit/3a9aca00439ab59ed535dbc86c464447abeca092))
* borgo start propagates the api's real exit code and stops cleanly on sigint/sigterm ([9bbaf89](https://github.com/LuigiDavideMicca/borgo/commit/9bbaf89f67065ec87c9410e2ebc5b7a8b513e55c))
* bound the runtime's long-lived state - link observer, props cache, socket retries ([bcf9904](https://github.com/LuigiDavideMicca/borgo/commit/bcf99044342ee7b2fcefba993287c4ab8d9dfb5e))
* build and export fail hard when borgogen fails instead of shipping stale types ([f6e797b](https://github.com/LuigiDavideMicca/borgo/commit/f6e797b1eae916b35dd9d5cd1898009baa0f0b0e))
* builds stamp their mode so borgo start rebuilds a dev-built asset tree for production ([88b1946](https://github.com/LuigiDavideMicca/borgo/commit/88b19468a20b4b78a63e9c1d3181ce8a9817c601))
* cap websocket topic subscriptions and message payloads ([16c36f5](https://github.com/LuigiDavideMicca/borgo/commit/16c36f505f1f63179de9a9fa24ebdc3ddb560bc7))
* claim the history entry a fragment link creates so scroll keys stay distinct ([aa3ad32](https://github.com/LuigiDavideMicca/borgo/commit/aa3ad328261e5182a59befa0cbcc9a7b3ebd12e4))
* compressing a document no longer undoes its backpressure ([5276302](https://github.com/LuigiDavideMicca/borgo/commit/5276302dd7e339349f87ee4b6165dddfc2c2fe66))
* dev fallback server reports a busy port instead of rethrowing unhandled ([d68056d](https://github.com/LuigiDavideMicca/borgo/commit/d68056d01b1351a401cc20724af338655864449d))
* dev handles sigterm, tells the truth when the binary swap gives up, ignores nested node_modules ([2729ed7](https://github.com/LuigiDavideMicca/borgo/commit/2729ed78095a07f4b2a6749e3c6761489506a608))
* dev says so when the api dies on its own instead of quietly serving 502s ([a0407ab](https://github.com/LuigiDavideMicca/borgo/commit/a0407abd385896e60fff245311dec67512e62731))
* dev watcher forgets the content hash of a deleted file ([0d76b89](https://github.com/LuigiDavideMicca/borgo/commit/0d76b89979540ee226ad5de645ed6645511a4d07))
* doctor reads localized netstat by row shape and skips the write-lock probe off windows ([fc60ebe](https://github.com/LuigiDavideMicca/borgo/commit/fc60ebe0741ddfeeda686fb3aa8dbbce65fbb882))
* doubled slashes no longer alias the single-slash route ([c9af8d9](https://github.com/LuigiDavideMicca/borgo/commit/c9af8d9e2fa0c68fe3f5be99a7197911d1a52a07))
* drop a raw action document that lands after a popstate ([b042c63](https://github.com/LuigiDavideMicca/borgo/commit/b042c63df69378582afade95561cb4314025e435))
* duplicate csrf cookies with differing values read as no token ([d65f4e3](https://github.com/LuigiDavideMicca/borgo/commit/d65f4e3ca8906e89be600a5b35a865fea933fc59))
* enhanced posts surface errors and redirects faithfully, csrf covers anonymous actions, ws checks origin ([bb9f4be](https://github.com/LuigiDavideMicca/borgo/commit/bb9f4be89ebc44299ea1744f806970eeb19fefdb))
* enhanced submits echo the live csrf cookie, not a stale field ([c3e7f42](https://github.com/LuigiDavideMicca/borgo/commit/c3e7f42f4f75c78aa3d7e5dd9d91b5ad0d4218ca))
* enhanced submits keep native form encoding semantics ([e06d2be](https://github.com/LuigiDavideMicca/borgo/commit/e06d2bebb29e6bfa9818e5837b7b37c29443860e))
* export picks distinct ephemeral ports and ignores a shell API_URL ([c1264f5](https://github.com/LuigiDavideMicca/borgo/commit/c1264f5d1e9d39fdcdbebe548b47f0a0b908c43c))
* export writes decoded directory names so non-ascii params resolve behind static servers ([6f6308e](https://github.com/LuigiDavideMicca/borgo/commit/6f6308e0a06c708f7884b842b35cc7ee32e9a438))
* fragment history entries stop refetching, hover prefetch waits for real intent ([4b18f43](https://github.com/LuigiDavideMicca/borgo/commit/4b18f43a45b193b652bab54161c2a6d7e021168e))
* head requests drop the body on every path, healthz and error pages included ([39f9ed4](https://github.com/LuigiDavideMicca/borgo/commit/39f9ed4fca2e8d7ca7806676dedab225d6e9353d))
* help and version exit 0, overlay reconnects over wss on https, deploy init reports an unwritable file ([ad73c02](https://github.com/LuigiDavideMicca/borgo/commit/ad73c021af12b450677e8b7145ddf0e0b702deb5))
* hop-by-hop request headers stop at the proxy instead of reaching go ([37097e9](https://github.com/LuigiDavideMicca/borgo/commit/37097e9b3de6daa3788d76c94ea6f39ef8786571))
* inline script json escapes u+2028/u+2029 alongside the angle bracket ([1316ebd](https://github.com/LuigiDavideMicca/borgo/commit/1316ebdefa6e9ebd0c81d0d6b741874f63e9f25e))
* precompression survives a file that vanished between the scan and the read ([26471c6](https://github.com/LuigiDavideMicca/borgo/commit/26471c6bca088fc052752f967173203c5df3c0df))
* production limits on the front server - api header deadline with 504, bounded request bodies, csrf reject before body parse, 405 carries allow, healthz probe memoized ([ee4f7c0](https://github.com/LuigiDavideMicca/borgo/commit/ee4f7c09073e5e0640b1676d3ae9a7b4a9d13c87))
* replay the saved scroll position on a back/forward full load ([ac6228e](https://github.com/LuigiDavideMicca/borgo/commit/ac6228e857df126070694b321fa6bbd2320e6158))
* runtime rejects script-scheme redirects and survives malformed action payloads ([761bec1](https://github.com/LuigiDavideMicca/borgo/commit/761bec1a385af25cf62166f8d2e0b18deb655b4a))
* ssr streams with backpressure, stops when the client goes away ([8c2b8f8](https://github.com/LuigiDavideMicca/borgo/commit/8c2b8f836640ca9b86da814814989cf3b98131b0))
* the browser's host stops deciding what go reads as its own ([16ec3a1](https://github.com/LuigiDavideMicca/borgo/commit/16ec3a1568c6d0a88fecd75d66aab318d1d226f7))
* the csrf registry can be cleared, so its bare-path test owns its state ([3698e89](https://github.com/LuigiDavideMicca/borgo/commit/3698e89253e354a69323fbae074eacd0523ec912))
* the port probe binds the wildcard, so a port the go api holds reads busy ([f7a0fb1](https://github.com/LuigiDavideMicca/borgo/commit/f7a0fb1ddcccd46acfec2fb1031d9357b3d867a6))
* the precache stamp folds in the bytes of the assets whose names never move ([ab334e8](https://github.com/LuigiDavideMicca/borgo/commit/ab334e8370bf2e7cf4e010c517179b844097f5c9))
* the server reads the csrf token like the browser does, ambiguity and all ([ab3c76f](https://github.com/LuigiDavideMicca/borgo/commit/ab3c76f551095cc23df0bd590a4deff5be6454ee))
* the whole dev and start tree dies with its parent, no more stale processes ([03a1fd5](https://github.com/LuigiDavideMicca/borgo/commit/03a1fd5b24600bc6eaef56b3e214bf4d2570c646))
* the ws and push endpoints answer with the security headers too ([272f749](https://github.com/LuigiDavideMicca/borgo/commit/272f749ab8df40ae3be90cd8542b10f35fff1cfe))
* unserializable props fail before the render, not after it ([81998d1](https://github.com/LuigiDavideMicca/borgo/commit/81998d1298ce6d28f6c4afb4c15ac3b43866b492))


### Performance Improvements

* hoist the ssr hot path's per-request string and route work to boot ([5e00b7c](https://github.com/LuigiDavideMicca/borgo/commit/5e00b7c2cb9fc79cc85433e6e92cd35d23124f72))
* index public/ at boot, serve assets with etags and 304s ([aa2a817](https://github.com/LuigiDavideMicca/borgo/commit/aa2a817abc98cf49903e00f745e6557e15229db9))
* scriptJson chains replaceAll instead of a regex callback pass ([3bb5156](https://github.com/LuigiDavideMicca/borgo/commit/3bb5156324aa07642c9a51c3997092ac7623fffe))


### Miscellaneous Chores

* cut the 0.20 release ([cd2503d](https://github.com/LuigiDavideMicca/borgo/commit/cd2503dd0ea7850f2f95c1b6cb4abdf0513a9b5f))

## [0.11.0](https://github.com/LuigiDavideMicca/borgo/compare/v0.10.1...v0.11.0) (2026-07-30)


### Features

* /healthz on both servers and opt-in prometheus metrics on the front ([530810e](https://github.com/LuigiDavideMicca/borgo/commit/530810ea11b2cafa1b0694336721b511a3d30d55))
* borgo deploy init writes the blessed caddy, nginx, systemd and compose configs ([3f6e6fc](https://github.com/LuigiDavideMicca/borgo/commit/3f6e6fc9ee9044169b3d57bbc9fc947751961c3f))
* borgo doctor diagnoses the environment with actionable fixes ([01ff323](https://github.com/LuigiDavideMicca/borgo/commit/01ff323117ec16208c3cf905f1edd4a8d719eec3))
* borgo export prerenders static routes into dist/site, loaders opt in with prerender ([7d7cfa2](https://github.com/LuigiDavideMicca/borgo/commit/7d7cfa2e12114ed4ce95e6b01ad5b5ed3625dfe9))
* systematic auth, borgo.Auth handlers over stdlib pbkdf2, Authed middleware and csrf-protected actions ([304b144](https://github.com/LuigiDavideMicca/borgo/commit/304b144ba275e738e1418ca4ac58fddbdef0f932))
* typed channel.publish, borgogen rejects slashed push topics, export writes 404.html ([462bcee](https://github.com/LuigiDavideMicca/borgo/commit/462bcee5d1decc087f58e84baf5e5f091474e4af))
* typed websocket events, borgo.PushT feeds a generated event map that types subscribe ([3eaad62](https://github.com/LuigiDavideMicca/borgo/commit/3eaad62964d6b638fda2a79297a9f1cde3757c51))


### Bug Fixes

* a client disconnect mid-stream crashed the server, cancel through the reader ([2a323c9](https://github.com/LuigiDavideMicca/borgo/commit/2a323c9e4fcac0dfc5d8aa4c5e162347f2500298))
* answer head requests instead of 405, body stripped after render ([3aece13](https://github.com/LuigiDavideMicca/borgo/commit/3aece13c30a7f3af3a5d25e5782313b1faf77bc5))
* cap proxy retry buffering at 10mb, large or unsized bodies stream through ([067e971](https://github.com/LuigiDavideMicca/borgo/commit/067e97145e4cfc1dcff43c7d89b47af484894b2f))
* compare the push key in constant time ([c15905b](https://github.com/LuigiDavideMicca/borgo/commit/c15905b4e6038642fc4529d8af7fa881b238f370))
* decode static paths and route params safely, check traversal on the decoded form ([6a5c8a1](https://github.com/LuigiDavideMicca/borgo/commit/6a5c8a1fed57c40ca640e998950773ad67e71621))
* dev kills its children on any exit, a broken go edit keeps the previous api serving ([2a5a4d5](https://github.com/LuigiDavideMicca/borgo/commit/2a5a4d5ad33f7247ba11522af6382333243e63c2))
* export lists 404.html apart, counts assets logically and survives zero pages ([10319fe](https://github.com/LuigiDavideMicca/borgo/commit/10319fef1e1a4c4627c48ee93203804e68efca88))
* export summary reports page failures instead of a green check ([07e1b05](https://github.com/LuigiDavideMicca/borgo/commit/07e1b05ece70f16ae90dcbd52edf37bbc7aef2bb))
* friendly guidance when a stale api process blocks the binary swap ([441718a](https://github.com/LuigiDavideMicca/borgo/commit/441718af517c4cd6b3cbfee8d86510abd35a1d4e))
* retry refused connections while the api restarts, actions and loaders included ([c1d0c35](https://github.com/LuigiDavideMicca/borgo/commit/c1d0c354ec85bd21549f3d2c80e8ae8fcbcf461d))
* stale navigations must not render over newer ones, back flushes the pending scroll save ([5b20547](https://github.com/LuigiDavideMicca/borgo/commit/5b205477e6f2cc9bcb5fd99f3ed4be0d623719a8))
* stamp-guard reloads on hydrated pages, a reconnect must not replay them ([ae29812](https://github.com/LuigiDavideMicca/borgo/commit/ae2981254d26536eeec59caaa794beab0e40fb83))

## 0.10.1 (2026-07-29)

Version convergence: both packages now share one linked version.


### Bug Fixes

* serve precompressed assets and gzip dynamic responses ([e68a8ef](https://github.com/LuigiDavideMicca/borgo/commit/e68a8ef6eac4c156d316e7511174c9a0f62e1569))

## [0.9.1](https://github.com/LuigiDavideMicca/borgo/compare/v0.9.0...v0.9.1) (2026-07-29)


### Bug Fixes

* compile scss with sass-embedded, dropping the postinstall bun blocks on fresh installs ([bb4ba67](https://github.com/LuigiDavideMicca/borgo/commit/bb4ba67afab310ec5bbe4809f371cc3d29ced608))
* document the bun shim path failure and the safe ways around it ([f6404d0](https://github.com/LuigiDavideMicca/borgo/commit/f6404d039255befde493e109dfe29a11ae1befd1))
* fall back to ascii marks on legacy windows consoles ([f4ef03d](https://github.com/LuigiDavideMicca/borgo/commit/f4ef03dd95ccd6187b56a8746e350bbe4bce0100))
* make hot reload reliable and give hook edits next-level fast refresh ([51ff7e1](https://github.com/LuigiDavideMicca/borgo/commit/51ff7e105827de7878bb0da3fde63616db0a1d2d))
* publish the runtime as borgo-framework, npm rejects the short name ([1c8d5ca](https://github.com/LuigiDavideMicca/borgo/commit/1c8d5caa7128fc3eb137715d91eb14edccb46d0d))
* rename the generated entry imports to borgo-framework ([35e1a73](https://github.com/LuigiDavideMicca/borgo/commit/35e1a73e91d20df7e54f81d85d25d07d625bb234))
* treat piped windows output as legacy too, powershell decodes it as ansi ([a9450df](https://github.com/LuigiDavideMicca/borgo/commit/a9450df0684907b1ab68c5e9a1718be66c8837b4))

## 0.9.0 (2026-07-29)


### Features

* branded cli and server output ([8906f7e](https://github.com/LuigiDavideMicca/borgo/commit/8906f7eb7fc235ab19b7ce7dd3690a7fbfd60c36))
* client-side navigation ([285faf2](https://github.com/LuigiDavideMicca/borgo/commit/285faf291bde1fd2f631bb6c46174fa06f7117f5))
* complete the typed bridge - helpers, writejson, type overrides, typed request bodies ([d9471ee](https://github.com/LuigiDavideMicca/borgo/commit/d9471eef83e524ba0ea5d97ca2349374db168198))
* deploy story - dockerfiles, compose, deploy guide, split-mode start ([6bc02d6](https://github.com/LuigiDavideMicca/borgo/commit/6bc02d632a0dff0af48f869ede2bcbabfad90c38))
* error overlay, custom error pages and framework violation messages ([6252297](https://github.com/LuigiDavideMicca/borgo/commit/62522976baedb79e24177a54ef0f0f132cd5cff0))
* fast refresh over a dev websocket channel, css hot swap ([33f9ff4](https://github.com/LuigiDavideMicca/borgo/commit/33f9ff440ef246c61953b8afdbae6c8035b3517f))
* first-class server-sent events ([dd0b714](https://github.com/LuigiDavideMicca/borgo/commit/dd0b7140cb71f096dfadb4d31fa0a4778d7e8db9))
* first-class websockets - topic relay on the front server, borgo.Push from go ([ac35262](https://github.com/LuigiDavideMicca/borgo/commit/ac35262818ebb2d9d857b857855bc57c3bdfb0fe))
* form actions ([cf5f81e](https://github.com/LuigiDavideMicca/borgo/commit/cf5f81e00c190812bd730912c96e0919468ef7cc))
* islands - independent hydration on hydrate=false pages ([d4d8b15](https://github.com/LuigiDavideMicca/borgo/commit/d4d8b1581b966d16e49aa3933bf768f2ab7b6211))
* nested layouts, head management and streaming ssr ([45865b0](https://github.com/LuigiDavideMicca/borgo/commit/45865b0361f787ffc01e99f5984f5d50828f4d1f))
* per-page code splitting with lazy route chunks ([454493b](https://github.com/LuigiDavideMicca/borgo/commit/454493bea3b88f33540b850d9f51ab87536d4469))
* per-page partial hydration ([50674d1](https://github.com/LuigiDavideMicca/borgo/commit/50674d169a6f2276995af84b9b3831ebe7b35949))
* prefetch on hover and viewport, per-entry scroll restoration ([6d81af1](https://github.com/LuigiDavideMicca/borgo/commit/6d81af14ce68c3577619d9e305eb18641252bcbf))
* route directives replace init boilerplate ([82f891e](https://github.com/LuigiDavideMicca/borgo/commit/82f891ed051895d340fdbe7265772535ea726234))
* signed-cookie sessions, cache helpers, loader guards with cookie forwarding ([334ff70](https://github.com/LuigiDavideMicca/borgo/commit/334ff70e5faa2f8f949ed8b22e8f22342339ae7f))
* strip loaders and actions from client chunks ([0f92044](https://github.com/LuigiDavideMicca/borgo/commit/0f92044abb5c98e25418f5d39835600f917da4f5))
* typed go-to-ts bridge via borgogen ([eef2c27](https://github.com/LuigiDavideMicca/borgo/commit/eef2c27b18786c3117fcc8382c40bfe1a54e591e))


### Bug Fixes

* debounce watch rebuilds per side ([66e2dd8](https://github.com/LuigiDavideMicca/borgo/commit/66e2dd88a216e5fef6ffaba0861371f40e6167e4))

# The security properties, and the tests that hold them

What [security.md](../security.md) and [sites.md](../sites.md) promise, property by property: the test that proves each one, what that test asks, and what is still unproven. Written for 1.4.1, when the first sites on 1.4 were audited; kept so that a release that breaks a property breaks a test with its name on it.

How to read it. **Before** is what the suite held when the matrix was drawn; **1.4.1** is what was added for it. A test is named `file::Test`, Go tests in the repository root, bun tests in `packages/borgo/test/`, Playwright in `e2e/`. **Fixed** marks a property that did not hold: the test was written first and failed, and the fix is in the same release. **Unproven** is said where it is true.

Summary: 45 properties in seven groups, and nine more found in the attack round of 1.4.2 (section 8). Before 1.4.1, 3 were held whole by a test of the door a request comes through, 29 in part - a unit of the mechanism, or one case of many - and 13 by none. After it, 43 are held whole and 2 in part; 16 of them did not hold, each has a test that failed first, and each fix is in 1.4.1.

## 1. Which site a request is for

| Property | Before | 1.4.1 |
| --- | --- | --- |
| A name no site answers under is refused, `421`, on every door: pages, props, actions, `/api`, files, `/_vitals`, `/_theme`, `/_image`, the sitemap, `robots.txt`, `llms.txt`, feeds, cards, `/ws`; nothing is rendered, handled or stored under it | `sites_test.go::TestANameNoSiteAnswersIsRefusedOrSentToTheDefaultSite`, a page alone | `security_sites_test.go::TestANameNoSiteAnswersIsRefusedOnEveryDoor`: 25 doors under 6 names, the render service and the api never asked, the refusal never storable |
| The monitors answer whatever the name; the names of the two processes answer under none | `/healthz` in the test above | `security_sites_test.go::TestTheMonitorsAnswerAnyNameAndTheInternalNamesNone` |
| A port, a dot at the end, capitals: the same site, and the same cached copy | `sites_test.go::TestAHostIsItsSiteLoopbackTheDefaultsAndAnyOtherIsRefused`, the lookup alone | `security_sites_test.go::TestASiteIsItsNameHoweverItIsSpelled`, through the front and the cache; look-alike names refused |
| `X-Forwarded-Host`, `Forwarded`, `X-Host`, `Origin` and the like never select a site, from a trusted proxy neither | `trace_hops_test.go::TestNoInternalNameOfAClientReachesTheRenderService`, one name | `security_sites_test.go::TestNoHeaderBesideTheHostSelectsASite`: nine headers, both trust settings, on the cached copy too |
| An absolute request target is the one name of the request: the site, the render and the cache key are decided from it, and a `Host` header that disagrees decides nothing | none | `security_sites_test.go::TestAnAbsoluteRequestTargetIsTheOneNameOfTheRequest`, over a real connection. Go follows RFC 9112 here: the target's name replaces `Host`; what is proven is that there is never a second name |
| One site's cached page, sitemap, `robots.txt`, `llms.txt`, feed, card, canonical and analytics id are never an answer of another | `sites_test.go::TestACachedPageIsOneCopyPerSiteAndCarriesItsSiteTag`, a page; `packages/borgo/test/sites.test.ts`; `e2e/sites.e2e.ts` | `security_sites_test.go::TestNoCopyOfOneSiteIsAnAnswerOfAnother`: six kinds, both orders, GET and HEAD, on a hit; `::TestACopyKeptOnDiskIsItsSitesAfterARestart` |

Unproven: that a card's policy never arrives at the front with `anyHost` in an app with `sites.ts` is the render service's doing (`card-routes.ts`), held by `sites.test.ts` on that side alone.

## 2. What a client says of itself

| Property | Before | 1.4.1 |
| --- | --- | --- |
| The eight names the processes state to each other never reach the render service from a client | `trace_hops_test.go::TestNoInternalNameOfAClientReachesTheRenderService` | unchanged |
| The same eight never reach a handler of the api or `api/middleware.go` | four of them: `sites_test.go`, `country_test.go`, `isr_front_test.go` | **Fixed.** `X-Borgo-Internal`, `-Session`, `-Locals` and `-Shared` were deleted only on the way to the render service. `security_headers_test.go::TestNoStatedNameOfAClientReachesAHandlerOrTheMiddleware`, on the front and on an api alone |
| `X-Request-Id`, `traceparent` and `tracestate` from a client outside the trusted proxies are replaced: in what a handler reads, in what the render service is sent, in the access log | `observe_test.go`, `trace_test.go`, the units | `security_headers_test.go::TestWhatAnUntrustedClientSaysOfItselfIsBelievedNowhere`, through the front |
| `X-Forwarded-For`, `X-Real-IP` and `Forwarded` from such a client are not `ClientIP`, not the log's `client`, and not sent on | `attempts_test.go`, `front_test.go` | **Fixed.** `X-Real-IP` reached the render service as the client wrote it. Same test |
| None of it is in a cache key or a limit's key: `borgo.Limit`, the vitals limit | `attempts_test.go`, the login limit | `security_headers_test.go::TestNoForgedHeaderIsInACacheKeyOrALimitsKey` |
| A trusted proxy's word is kept, and borgo's own names are not a proxy's to state either | `front_test.go::TestFrontKeepsTheForwardedChainItWasHanded` | `security_headers_test.go::TestATrustedProxysWordIsKept` |

## 3. What a cached copy depends on

| Property | Before | 1.4.1 |
| --- | --- | --- |
| No header and no cookie of a visitor reaches the render of a copy for everybody, and none chooses another copy | `isr_test.go::TestAnonymisedDropsEveryPersonalHeader`, the function | `security_cache_test.go::TestNoHeaderOrCookieOfAVisitorIsInACopyForEverybody`: thirty headers on the wire, read back from the copy |
| A `borgo_theme` outside the three words, a language the page is not written in: the default's copy, and no copy of their own | `isr_theme_test.go`, `isr_language_test.go` | `security_cache_test.go::TestAThemeOrALanguageThatIsNoneChoosesTheDefaultsCopy`, through the front |
| A theme `borgo.SetTheme` chose for one person is on their answer alone: never in the copy, never on an answer a cache may keep; a word `theme.ts` does not have reaches no cookie, key or header; copies are the combinations declared, 32 at most (1.6) | none: new | `theme_test.go` |
| Another spelling of an address is redirected to the one, a look-alike is another address, a suffix that looks like a file is never the page's copy nor marked public | `isr_front_test.go::TestFrontKeysTheCacheOnTheCanonicalPath` | `security_cache_test.go::TestACopyIsOneAddressAndNoOtherSpellingOfIt`: case, `.css`, `;`, `%2E`, `%00`, and an uncached page under a file's name |
| `Vary` says what the copy varies on | contains-checks in `isr_*_test.go`, `cdn_test.go` | `security_cache_test.go::TestAnAnswerThatIsSomebodysIsNeverKept`: exactly `Accept-Encoding` on a plain page |
| An answer that set a cookie is never kept and never public | `isr_test.go::TestIsrRefusesWhatCannotBeShared`, `cache_test.go` | same test, through the front under `BORGO_CDN` |
| A copy asked for through a mirror is rendered for the scheme it is keyed on | none | **Fixed.** The mirror's scheme was in the key and not in what the render was told: an `https` key held an `http` page. `security_cache_test.go::TestACopyAskedThroughAMirrorIsRenderedForTheSchemeItIsKeyedOn` |
| The queries of one page never evict another page, and the cache has a size in bytes | none | **Fixed.** `security_cache_budget_test.go::TestQueriesOfOnePageNeverEvictAnotherPage`, `::TestThePageCacheStaysUnderItsBytes` |
| A page that declares its query is keyed on, and rendered with, those names alone | none (new) | `security_cache_budget_test.go::TestAPageThatDeclaresItsQueryIsKeyedOnThoseNamesAlone`, `::TestTheQueryOfAKeyIsWhatThePageDeclared`; `isr-query.test.ts` |
| A mirror's copies follow the same two rules: a page keeps 16 copies of queries it never declared, and a declared query is the key | none | **Fixed.** A mirror keyed on the query as sent, and the queries of a page could push out the page's own copy. `mirror_query_test.go::TestTheQueriesOfOnePageNeverTakeItsOwnPlaceOnAMirror`, `::TestAMirrorKeysAPageOnTheQueryThePageDeclared`, `::TestTheOriginTellsAMirrorTheQueryAPageDeclared` | whole |

In part: `User-Agent` and `Accept` of whoever asked first do reach a shared render, by design and documented; a loader that branches on them writes one visitor's branch into everybody's copy, and nothing stops it. Unproven: what a third-party CDN does with these answers - whether it honours `Vary`, `private` and the surrogate keys - is that CDN's, and no test here can say.

## 4. The small doors

| Property | Before | 1.4.1 |
| --- | --- | --- |
| `/_vitals`: its site's pages alone, with `Sec-Fetch-Site` and without | `vitals_test.go::TestVitalsRefusals`, `vitals_door_test.go` | `security_vitals_test.go::TestVitalsAreReportedByThisSitesPagesAndNobodyElse`: eleven shapes of origin |
| `/_vitals`: a body of a kilobyte, values within reason, nothing refused in the metrics, an address nobody wrote a page for folded into one label | `vitals_test.go` | `security_vitals_test.go::TestAReportOfVitalsIsAFewNumbersWithinReason`: `1e400`, `NaN`, a chunked body, 300 made-up addresses |
| `/_vitals`: the limit counts the peer, or the client a trusted proxy names | every test trusted everybody | `security_vitals_test.go::TestTheVitalsLimitCountsTheClientAProxyNamesAndNoOther` |
| `/_theme`: the way back is a path of this site for every `back` and every `Referer`; no line of a client's in a header; the cookie's attributes | `theme.test.ts`, `theme-door.test.ts` - whose backslash cases were escapes that wrote no backslash | `theme-door-security.test.ts`: 60 shapes, each checked by where a browser would land |
| `/_theme`: another origin is refused; a theme is one of three words; any other method is `405` | the handler alone | **Fixed.** The render service called the door for a POST alone, and a GET went on to the router. Same file |
| `/_image`: listed sources, widths and formats; a guarded file judged by its own address; the name it has on disk | `images_runtime_test.go`, `images_guard_test.go` | unchanged, and held whole |
| `/metrics`: `404` without the token, on its one address | `metrics_more_test.go::TestMetricsAreNotReadThroughTheProxy` | **Fixed.** `/metrics/` and `/metrics%2F` were `/metrics`. `security_monitors_test.go::TestTheMonitorsAnswerOnTheirExactAddressAlone`, `::TestNoOtherSpellingOfMetricsSkipsItsToken` |
| `/metrics`: the token compared in constant time, and guessing it limited | `subtle.ConstantTimeCompare`, untested; no limit | **Fixed.** `security_monitors_test.go::TestAnAddressThatGuessesTheMetricsTokenIsNoLongerListenedTo`. In part: that the comparison is constant-time is read from the source, not measured |

## 5. Paths

| Property | Before | 1.4.1 |
| --- | --- | --- |
| No spelling of an address - encoded steps, double encoding, backslashes, NUL, overlong UTF-8, dots and blanks a filesystem drops, `::$DATA` - reaches a file outside `public/`, a hidden file, the app's source or a name of the two processes | `static_test.go` on the file server alone; `slash_alias_test.go` for `/api`; `front_test.go::TestFrontInternalNamesAreNotPublic` for requests built by hand. `e2e/static.e2e.ts` sends what a browser normalises first | `security_paths_test.go::TestNoSpellingOfAnAddressReachesWhatIsNotPublic`: 90 addresses over a real connection, through the whole front |
| No source map is served in production | the build keeps its own out; one left there answered `200` | **Fixed.** `security_paths_test.go::TestNoSourceMapIsServedInProduction` |
| A file `api/middleware.go` guards is guarded under every name the disk answers to | none | **Fixed.** On a disk that folds case `/PRIVATE/report.txt` was served past a `Matcher` of `/private/*`. `security_paths_test.go::TestAGuardedFileIsGuardedUnderEveryNameTheDiskAnswersTo` - which proves it only where the disk folds case; on Linux it passes without asking the question |
| `.borgo/`, dotfiles and the app's source are not addresses | `static_test.go`, `serve-assets.test.ts` | the first test above, and `e2e/security.e2e.ts` on a real build |

In part: a `[param]` of a page may hold a backslash or a NUL, where a catch-all refuses them; a loader that joins a param into a path of the disk is the app's to guard.

## 6. Documents

| Property | Before | 1.4.1 |
| --- | --- | --- |
| Every kind of answer leaves with the headers: a page, a cached copy, a 404, an action, the api, a file, an svg, the redirect to an address's one spelling, and borgo's own `400`, `404`, `414` and `421` | `security_test.go` on the middleware; `front_test.go::TestFrontPutsSecurityHeadersOnWhatItAuthors`, two headers on five answers | `security_documents_test.go::TestEveryKindOfAnswerLeavesWithTheSecurityHeaders`: six headers on seventeen answers, and the policy's `script-src` |
| A copy for everybody carries a nonce for each visitor, never the render's | `isr_test.go::TestIsrRemintsTheNoncePerReplay`, `isr_front_test.go`, `isr_replay_test.go` | `security_documents_test.go::TestACopyForEverybodyCarriesANonceForEachVisitor`: twelve answers, gzip and not; `e2e/security.e2e.ts` in a browser |
| `script-src` never says `unsafe-inline` or `unsafe-eval`, and the browser enforces it | `util.test.ts`, `csp.test.ts` | `e2e/security.e2e.ts`: an inline script, a handler, `eval` and a script of another origin, each refused by the browser |
| Text from a param, a query, a search box or a frontmatter is text: in the title, the meta, the links, the language, the body | `util.test.ts` "headHtml", "head links", the functions | `document-escaping.test.ts`: 17 strings through a real render, read back with a parser; `e2e/security.e2e.ts` on the 404 page and a page |
| The props, the JSON-LD, the site and the language a document carries cannot be closed from data: `</script>`, `<!--`, U+2028, U+2029 | `util.test.ts` "scriptJson", `json-ld.test.ts`, `render-page.test.ts` for `</script>` in props | `document-escaping.test.ts`: the same 17, parsed back to the value that went in, with nothing run |

Unproven, and said in security.md: an answer Go's `net/http` writes before any handler - a request line that is not HTTP, headers past 1 MiB - carries none of the headers.

## 7. What a stranger can make the process do

All new in 1.4.1, each found on a live site.

| Property | Test |
| --- | --- |
| An address past `BORGO_MAX_URL` is refused `414` at the door, before the cache, the log or the render service | **Fixed.** `security_logs_test.go::TestAnAddressLongerThanTheLimitIsRefusedAtTheDoor`, `::TestTheLimitOfAnAddressIsTheOperatorsToSay` |
| No log line holds a query, a control character a client sent, or more than a line's worth of a path | **Fixed.** `security_logs_test.go::TestAKeysLabelIsItsPageNotWhatAClientTyped` |
| A note of the cache is said once per route, not once per address; a render service that is down, once a second | **Fixed.** `security_logs_test.go::TestTheCacheSaysAThingOncePerRouteAndNeverAQuery`, `::TestARenderServiceThatIsDownIsSaidOnceAMomentNotOncePerRequest` |
| The render service is asked for `BORGO_MAX_RENDERS` pages at once; the rest wait a moment or are told to come back; a cached copy, a file, the api and the monitors are served meanwhile | **Fixed.** `security_renders_test.go::TestTheRenderServiceIsAskedForAsManyPagesAsTheLimitAndNoMore`, `::TestARequestWaitsAMomentForAPlace`, `::TestASharedRenderTakesAPlaceLikeAnyOther` |
| A file of the build that is not there is answered without a render | **Fixed.** `security_renders_test.go::TestAMissingFileOfTheBuildIsAnsweredWithoutARender` |
| One client holds `BORGO_MAX_CONNECTIONS_PER_CLIENT` streams and sockets, by the address a trusted proxy gives | **Fixed.** `security_streams_test.go::TestOneClientHoldsOnlySoManyConnections`, `::TestAnEventStreamPastTheClientsLimitIsRefused` |
| With `BORGO_RENDER_DOWN_EXIT`, a render service that stays down ends the process | `security_render_down_test.go::TestTheFrontLeavesWhenTheRenderServiceStaysDown`, `::TestARenderServiceThatNeverAnsweredIsNotAnOutage` |

Unproven: the figures. These tests hold that each bound exists and is kept; that 64 renders, 64 MiB and 200 connections are the right numbers for a given machine is a measurement, made on replicas of the live sites and not repeated by the suite. A page no route answers is a render each, bounded by the render limit, unless the app's `_404.tsx` exports `revalidate` and says its answer is everybody's: `not_found_cache_test.go` holds that the copy is then one per site and theme, holds no address and no cookie, is never public, and is not kept when the render set a cookie.

## 8. Found in the attack round of 1.4.2

The live 1.4 sites, a replica of them with the server's limits, and borgo's own example were attacked in December 2026: scanners, the doors by hand, fuzzing (19 targets, 307 million inputs), load and slow clients, and two static analysers read against the code. Each property below did not hold, or was held by no test of the door; each test failed first, and each fix is in 1.4.2.

| Property | Test |
| --- | --- |
| A number field of a form refuses a megabyte of digits at once (it took 545 seconds of the render service) | **Fixed.** `packages/borgo/test/forms-actions.test.ts`, "a number field refuses a megabyte of digits at once" |
| A path, and a card's image, are read in time linear in their length (`/\/+$/` and the comment group of `isSvg` were quadratic) | **Fixed.** `packages/borgo/test/regex-time.test.ts` |
| A body that trickles less than a KiB a read timeout is cut at it, as a silent one is; one that keeps arriving never is | **Fixed.** `front_deadline_test.go::TestABodyThatTricklesIsCut`, with `::TestASlowUploadOutlivesTheReadDeadline` unchanged |
| One client address holds `BORGO_MAX_BODIES_PER_CLIENT` requests with a body; the next is refused before its body is read; a request with no body is not counted | **Fixed.** `front_deadline_test.go::TestOneClientHoldsOnlySoManyBodies` |
| Api requests in flight are bounded by default, and a limit does not cost the route label of the counters | **Fixed.** `guard_test.go::TestTheGuardReadsItsEnvironmentAndRefusesWhatItCannot`, `front_chain_test.go::TestThePublicPortHandsAHandlerItsIDItsLabelAndItsCollector` (which failed with the default on) |
| The page copies kept on disk are the owner's alone, and a directory an earlier release left open is closed | **Fixed.** `isr_test.go::TestTheCopiesKeptOnDiskAreTheOwnersAlone` |
| An app served over https issues Secure session and csrf cookies without being told, outside dev | **Fixed.** `session_test.go::TestAnUnsetSessionSecureFollowsTheOrigin`, `packages/borgo/test/util.test.ts` (both halves, one rule) |
| A report to `/_vitals`, an `Accept-Language`, a theme cookie: whatever the bytes, nothing accepted is outside its grammar, and no visitor's string becomes a language or a key | `fuzz_strangers_test.go::FuzzVitalsReport`, `::FuzzNegotiateLanguage`, `::FuzzPageTheme` (were unit tests alone) |
| The proxy `borgo deploy init` writes cuts a client slow to send its headers | **Fixed.** `packages/borgo/test/deploy.test.ts`, "caddyfile cuts a client slow to send its headers" |

Held, and tested in the round without a change: request smuggling between Caddy and the front, cache poisoning by 23 headers and cache deception, `/_image` (no fetch from anywhere, pixel bombs refused from the header), reflected markup in every page, the per-client limits of 1.4.1 behind a proxy that rewrites `X-Forwarded-For`.

Unproven: that 64 bodies per address and 1024 api requests are the right numbers for a given machine. Measured on a replica of the live sites (half a core, 384 MiB): 3,000 trickling bodies from one address held 183 MiB before 1.4.2.

## 9. Found in the attack round of 1.5.0

piazza, a chat built on borgo, was attacked in December 2026 on a replica of its public instance: the inputs and parsers, the outside, and the identity flows. Each property below is borgo's part of a finding; the app's part is piazza's. Each test failed first, and each fix is in 1.5.0.

| Property | Test |
| --- | --- |
| The csrf token a page carries is a different string in every response and unmasks to the cookie's token; both halves accept it and the token as it is, and the cookie a streamed document sets carries it masked (BREACH: the page is gzip and reflects its address) | **Fixed.** `packages/borgo/test/csrf-rejects.test.ts`, "csrfRejects: the masked token"; `packages/borgo/test/document-whole.test.ts`, "the field is the cookie's token masked afresh, never the token"; `packages/borgo/test/render-page.test.ts`, "the late cookie carries the token masked"; `csrf_test.go::TestApiCsrfAcceptsTheMaskedToken` (the same vectors in both halves) |
| A sign-out can end the session on the server, before the cookie goes; one the store did not take keeps the cookie and answers `503` | **Fixed.** `auth_logout_test.go::TestOnLogoutEndsTheSessionTheRequestCarriesBeforeTheCookieGoes`, `::TestASignOutTheStoreDidNotTakeKeepsTheCookie`, `::TestOnLogoutIsNotCalledWithoutASession` |
| A refused `/ws` handshake writes at most one short line a client in ten seconds and ten a second in all, and counts the rest; every refusal is still answered | **Fixed.** `ws_refusal_log_test.go::TestARefusedHandshakeIsLoggedOnceInAWhilePerClient`, `::TestARefusalLineIsShortWhateverTheClientAskedFor`, `::TestAFloodOfRefusedHandshakesDoesNotFloodTheLog` |
| With `BORGO_TRUSTED_PROXIES` unset, a private peer's `X-Forwarded-For` is not the client; the boot banner and the first such request say so | **Fixed.** `front_test.go::TestTrustedProxiesGrammar`, `security_proxy_warning_test.go::TestAForgedForwardedForFromAPrivatePeerIsNotTheClient`, `::TestAPrivatePeerForwardingWithTheDefaultIsSaidOnce`, `::TestTheBannerSaysTheTrustDefaultChanged` |
| A client address and a session open only so many websockets a minute; past it `429` before any topic is judged | **Fixed.** `ws_handshake_rate_test.go::TestHandshakesAreCountedPerClientInAWindow`, `::TestHandshakesAreCountedPerSession`, `::TestTheRelayAnswersAHandshakePastTheRate429` |
| One address holds a thousand streams and sockets, for a chat behind an office's NAT | **Fixed.** `ws_handshake_rate_test.go::TestOneAddressHoldsAThousandConnectionsByDefault` |
| A NUL character in any text of a bound body is refused `400` naming the field, in JSON, in a multipart form, and in a `defineForm` text field; bytes are not text | **Fixed.** `bind_nul_test.go::TestANulInATextFieldIsRefusedNamingTheField`, `::TestANulInAFormPartIsRefusedNamingTheField`, `::TestBytesAndNumbersAreNotText`; `packages/borgo/test/forms-actions.test.ts`, "a text field refuses a NUL" |
| The wait for a database connection can be bounded, and a dry pool is an error at the bound | **Fixed.** `pool_wait_test.go::TestPoolConnWaitsOnlySoLongForAConnection` |

Unproven: the numbers. 1200 handshakes a minute an address, 120 a session and 1000 sockets an address are a judgement - an office's reconnect after a deploy against one account's churn of 28 a second - and not a measurement on a replica; whether BREACH was practically exploitable on piazza was not tried, only its preconditions. That the default of `BORGO_TRUSTED_PROXIES` keeps a deployment working is held for a proxy on loopback; one in a container must be named, which the upgrade guide says.

## 10. Sign-in through SAML and LDAP, and the route other sites post to

New in 1.6. The two packages began in piazza and were attacked while they moved; what is marked fixed let something through there, and its test failed first. The paths are under `saml/` and `ldap/`, modules of their own.

| Property | Test |
| --- | --- |
| A route open to other sites is lent no session, by any way to one - the cookie, `GetSession`, `WithSession`, `api/middleware.go` - on any port | `cross_site_test.go::TestACrossSiteRouteTakesAPostFromAnySiteAndLendsItNoSession`, `::TestTheAppsMiddlewareIsLentNoSessionForACrossSiteRoute`, `::TestACrossSiteRouteIsLentNoSessionOnAnyPort` |
| Every other route refuses what it refused, one a cross-site wildcard also matches included | `cross_site_test.go::TestEveryOtherRouteStaysProtectedBesideACrossSiteOne` |
| Only a `POST` can be open, and borgogen refuses one that would answer nobody | `cross_site_test.go::TestHandleCrossSiteRefusesWhatItIsNotFor`, `cmd/borgogen/main_test.go::TestGenerateErrors` |
| An algorithm nobody should rely on is refused in the document as parsed: deflated, written in character references, inside an encrypted assertion, and as a digest under a stronger signature | **Fixed.** `hostile_test.go::TestAWeakAlgorithmIsFoundHoweverItIsWritten` |
| What the signature covered is what is read: a wrapped, an unsigned, a second assertion, a comment in the NameID | `saml_test.go` (wrapping, comments), `hostile_test.go::TestAnAssertionThatDoesNotSayEnoughIsRefused` |
| A document type, an entity, a document out of proportion are refused within a second | **Fixed** for namespaces (3.6 seconds a post). `hostile_test.go::TestADocumentOutOfProportionIsRefusedAtOnce` |
| An answer is used once, however many come at one moment, and not at all when the store does not answer | `flow_test.go::TestAnAnswerIsUsedOnceHoweverManyComeAtOnce`, `::TestTheFlowSaysWhatWentWrong` |
| An answer signs in the browser that asked, and no other; one that answers no request signs in nobody unless asked for | `flow_test.go::TestAnAnswerSignsInTheBrowserThatAskedAndNoOther`, `::TestASignInTheProviderBeganIsTakenWhereItIsAskedFor` |
| Neither `next` nor `RelayState` sends anybody to another site | `flow_test.go::TestTheFlowSendsNobodyToAnotherSite` |
| The metadata is read over https all the way, a turned key is followed without a flood of fetches, and a visitor who leaves does not cost the next one the sign-in | **Fixed.** `hostile_test.go::TestTheMetadataIsReadOverHTTPSAllTheWay`, `::TestAProviderThatTurnedItsKeyIsFollowed`, `::TestAVisitorWhoLeavesDoesNotCancelTheMetadata` |
| A name typed finds only itself, and an empty password is not asked about | `ldap_test.go::TestANameTypedFindsOnlyItself`, `::TestAnEmptyPasswordIsNeverAsked` |
| A name that finds two signs in neither, also where the directory caps its answers at one; an entry without a DN signs in nobody | **Fixed.** `fake_test.go::TestANameThatFindsTwoSignsInNeither`, `::TestAnEntryWithoutANameSignsInNobody` |
| StartTLS is not talked out of, and a certificate is checked: no password is sent | `fake_test.go::TestStartTLSIsNotTalkedOutOf` |
| A directory that goes quiet at any step, the StartTLS handshake included, holds a sign-in for its time and no longer | **Fixed.** `fake_test.go::TestADirectoryThatGoesQuiet` |
| A name nobody has costs what a wrong password costs | **Fixed.** `fake_test.go::TestANameNobodyHasCostsWhatAWrongPasswordCosts` |
| A referral is not followed | `fake_test.go::TestAReferralIsNotFollowed` |

Unproven: the two packages against a real provider and a real directory. `ldap/live_test.go` runs against an OpenLDAP that its first lines describe, and is skipped without one; it was not run for 1.6. The timing property is held by counting exchanges, not by a clock.

## 11. Found in the attack round of 2.0

One app with every feature of 2.0 in it, attacked whole. Four things did not hold; each test below fails without its fix.

| Property | Test |
| --- | --- |
| What the loaders of a `hydrate = false` page return, and it does not draw, leaves by no door: the document, the JSON of the props, the answer to a form sent by script, the lines of a navigation, an interceptor's props, the log, `public/`, `borgo dev`, `borgo export`. What an action returns is the answer to who posted | **Fixed.** `server-page-doors.test.ts` |
| Whoever asks for many cached pages and hangs up holds their own share of the renders and no more; a copy many wait for is made in the share of any of them; an old copy is served while its client is at its share, and that is noted as no failure | **Fixed.** `isr_share_test.go::TestAClientThatLeftManyKeptPagesHoldsItsShareOfTheRendersAndNoMore`, `::TestACopyManyWaitForIsMadeInTheShareOfAnyOfThem`, `::TestAStaleCopyServesWhileItsClientIsAtItsShare` |
| What a visitor who hung up left running is never cancelled - a promise the app keeps for everybody stays good, by document, navigation, streamed part and live part - and is counted for its client alone: at its share that client waits, and no other is refused for it, however many have left; nor is a client for what a page that was answered left; work that never ends stops counting | **Fixed.** `hang-up.test.ts`, `visits.test.ts` |
| Who asks for a cached page is never told of another client's lack of room: a render that gives up is joined by nobody | **Fixed.** `isr_share_test.go::TestAFlightThatGivesUpIsJoinedByNobody` |
| One client never has every place among the renders, however low the limit | **Fixed.** `isr_share_test.go::TestOneClientNeverHasEveryPlaceOfTheRenders` |
| How many kept components are drawn for a visitor who has left is bounded, and for one client; past it a component is drawn in its place | **Fixed.** `hang-up.test.ts`, `keep-places.test.ts`, `keep-store.test.tsx`; whose they are is the front's word: `isr_share_test.go::TestTheFrontSaysWhoseAPageRequestIs` |
| A rule over a page that somebody says to be leaving judges the address of that page, in `middleware.ts`, in a guard or in a loader, read from the request, through `once()` or from what a guard above handed down, whatever the spelling, the language, the site and the tenant; when it refuses, the page asked for is opened by its own rules and nothing is shown over the other | **Fixed.** `intercept-left-address.test.ts`, `intercept-left-places.test.ts`, `intercept.test.ts` |

Unproven: all of it was HTTP/1 without TLS. That 64, 24 and 256 are the right numbers for a given machine is not claimed by any test.

# Changelog

## [1.7.0](https://github.com/LuigiDavideMicca/borgo/compare/v1.6.0...v1.7.0) (2026-12-23)


### Features

* **deploy:** borgo deploy init fly and cloudrun, an app switched off when idle ([f0701a8](https://github.com/LuigiDavideMicca/borgo/commit/f0701a85874aaf53787d77215fd00973b4e3e33a))
* **images:** an app without sharp has its sizes from bun ([094f6ff](https://github.com/LuigiDavideMicca/borgo/commit/094f6ffc44a3b8dc474cb73114ce63716e46a7e3))
* **start:** BORGO_RENDER_PROCESSES, several render services behind the one front ([6a3c329](https://github.com/LuigiDavideMicca/borgo/commit/6a3c329882e15b67a088cea551e235f3aeafbcb5))
* the floor moves to bun 1.5.0 ([588a04f](https://github.com/LuigiDavideMicca/borgo/commit/588a04ff720898cb0309e26a8038ccc48965fd6a))


### Bug Fixes

* **borgogen:** a route's session, statuses and types say what a request meets ([2bf2faf](https://github.com/LuigiDavideMicca/borgo/commit/2bf2faf66e796dea3f670e26bcb40b2f7710bc77))
* **build:** server code that could reach the browser, and what else a hunt found ([a4068eb](https://github.com/LuigiDavideMicca/borgo/commit/a4068eba19ccde415d4765d80ac12ccd3ecd66c2))
* **build:** the binary a killed build left in dist/ is taken away by the next ([42d2fe9](https://github.com/LuigiDavideMicca/borgo/commit/42d2fe9b27f47b7c39b29bc53c169638a20f8959))
* **cache:** a page that answers 5xx keeps its last good copy ([af44673](https://github.com/LuigiDavideMicca/borgo/commit/af44673ee100f334504524ec1754708f70fdd223))
* **cache:** a saved page another process holds for a moment is still read at boot ([e0c638d](https://github.com/LuigiDavideMicca/borgo/commit/e0c638d90885a7e6f74057c8f673a49906d5c2fe))
* **cache:** the props of a page with cacheQuery are not its document ([b35adad](https://github.com/LuigiDavideMicca/borgo/commit/b35adad4612476ba037228dd90e31ed130d708fe))
* **cdn:** a page that was rendering when it was dropped is not kept outside ([6274b2e](https://github.com/LuigiDavideMicca/borgo/commit/6274b2e16e58b8eec3214d0cce0e000cbb3f866a))
* **cdn:** a process that is stopping sends the purges it still makes ([1c198aa](https://github.com/LuigiDavideMicca/borgo/commit/1c198aa7337805e986942a7f84d9f80688c78c01))
* **cli:** a start says that the last build failed at its go side, and a killed export's pages are taken away ([e55de95](https://github.com/LuigiDavideMicca/borgo/commit/e55de9502562e18de9a1a8424d8002ef818f670c))
* **client:** the build refuses server code an alias of a plugin leads to ([fa900fc](https://github.com/LuigiDavideMicca/borgo/commit/fa900fca524dc8cad5589170a280eea8436c76d8))
* **client:** the server code guard sees what a plugin's virtual module imports on bun 1.5 ([ae886f9](https://github.com/LuigiDavideMicca/borgo/commit/ae886f9a97dd45f922d31a6bd49827b2f8aacb92))
* **cli:** production's commands read .env.production, not .env.development ([5b1b9d6](https://github.com/LuigiDavideMicca/borgo/commit/5b1b9d6ee1c9157c14283492d0995bd1ccff4162))
* **content:** a link keeps its query, and one to the page that lists the entries is no missing entry ([2944f18](https://github.com/LuigiDavideMicca/borgo/commit/2944f189ccc490abc12613cee300f611a1f9f65c))
* **cron:** a clock set back does not stop a job for as long as it was wrong ([a58e386](https://github.com/LuigiDavideMicca/borgo/commit/a58e386541c4490a1e27331acd131c475db693ff))
* **cron:** a database away as a time comes does not lose the time ([1caa995](https://github.com/LuigiDavideMicca/borgo/commit/1caa9954df7672fbd5eb55a90b4caea2a6146016))
* **export:** a page is not replaced by an index.html of public/ at its address ([9e7543e](https://github.com/LuigiDavideMicca/borgo/commit/9e7543eaa0442ab1c3cdce784c08d19af0bb39fc))
* **front:** "private" can stand beside addresses in BORGO_TRUSTED_PROXIES ([cc4c5fa](https://github.com/LuigiDavideMicca/borgo/commit/cc4c5fa425aa0f49112429a4e9ac9b723f30cb36))
* **front:** a client still sending its body takes no render place ([f45249c](https://github.com/LuigiDavideMicca/borgo/commit/f45249c0c0f8875f166594af7d73eca185ce7d51))
* **front:** an Upgrade header is not a way past the limit of renders ([6584109](https://github.com/LuigiDavideMicca/borgo/commit/65841098ba3fba8525fadf288d3f6a7468583f60))
* **images:** a gif's first frame keeps its place on the canvas ([29fb98f](https://github.com/LuigiDavideMicca/borgo/commit/29fb98f7bd8a59c102a53355b504c134936f350b))
* **jobs:** a panic in Open is the job's failure, not the process's end ([cb3f611](https://github.com/LuigiDavideMicca/borgo/commit/cb3f611fb4402723db7fbf494595effb3ec823f3))
* **llms:** a heading underlined with = or -, or after a lone return, is one too ([0bb9c25](https://github.com/LuigiDavideMicca/borgo/commit/0bb9c251f54b7cbf166c8759d19e2846719c9036))
* **logs:** the line of a panic is one line, whatever the path ([eefa255](https://github.com/LuigiDavideMicca/borgo/commit/eefa2558664b456a07618f67eff4ee52585619f7))
* **migrate:** a postgres array is not a quoted name ([6cd53de](https://github.com/LuigiDavideMicca/borgo/commit/6cd53def8c5bdcc26bf75c6552c712ad56c4f02e))
* **oidc:** a redirect from https to http is not followed ([da86105](https://github.com/LuigiDavideMicca/borgo/commit/da861051cbbf20d966b71595c01e5ec5f8684fba))
* **otel:** the spans of the last requests are sent too ([e42cabe](https://github.com/LuigiDavideMicca/borgo/commit/e42cabe155944c6c6b5a0ed3a684de47b8b2870f))
* **saml:** the 90 seconds for clocks hold at the end of an answer too ([cdf100b](https://github.com/LuigiDavideMicca/borgo/commit/cdf100b943afdde33f1153ec56200cfb4a93a7df))
* **session:** RenewSession leaves alone who WithSession says the request is ([024843c](https://github.com/LuigiDavideMicca/borgo/commit/024843c863e62177ab64db308a09f3036aec4314))
* **storage:** an endpoint that spells its scheme's own port signs for the host without it ([52400ef](https://github.com/LuigiDavideMicca/borgo/commit/52400ef7abfd4ac7f7303d808f42ee2dc59f0694))
* **uploads:** on windows a file being served can be replaced ([0020a4b](https://github.com/LuigiDavideMicca/borgo/commit/0020a4b32b4fa5eb74b2f783cb65bcc1f09c8aa4))
* what a bug hunt found in the browser's half, and in borgogen ([51560db](https://github.com/LuigiDavideMicca/borgo/commit/51560dbf0730246d6ab68d4a161cff2d2f0c405b))
* **ws:** the handshakes of a session are its own ([4d3e901](https://github.com/LuigiDavideMicca/borgo/commit/4d3e901788dc39c40ac3c52e04b6e9efccf39d9e))


### Performance Improvements

* **build:** a form's schema only the action reads no longer goes to the browser ([8e972f6](https://github.com/LuigiDavideMicca/borgo/commit/8e972f655f58724d07fcf21ad44a5072ce262b6f))
* **cache:** a cached page with a nonce is compressed once, not at every visit ([8a1564c](https://github.com/LuigiDavideMicca/borgo/commit/8a1564c9b5116d55e0bd1658b5e5a4e4b8bb5958))
* **render:** a head's values are looked at once before they are escaped ([e5cf024](https://github.com/LuigiDavideMicca/borgo/commit/e5cf0245df4a20eb5916128f0dcd2373807c5fde))

## [1.6.0](https://github.com/LuigiDavideMicca/borgo/compare/v1.5.0...v1.6.0) (2026-12-22)


### Features

* a route that takes a post from any site, HandleCrossSite, lent no session ([24d7abd](https://github.com/LuigiDavideMicca/borgo/commit/24d7abdf88da4e1ccef9839752433976ff7837f7))
* **borgogen:** //borgo:route POST /path cross-site, and the word in the route's record ([ccf5387](https://github.com/LuigiDavideMicca/borgo/commit/ccf5387f4465ea87d8fbf202ca16275ac1d692cd))
* **borgogen:** type the events of borgo.PushEach ([d3d92d0](https://github.com/LuigiDavideMicca/borgo/commit/d3d92d01ffd1acf4d8ee9c8b00c28d084eb91a8c))
* **ldap:** sign-in against an LDAP directory, a module of its own ([dc83164](https://github.com/LuigiDavideMicca/borgo/commit/dc83164effd3c2a7996cb24b5b110dab44243e0a))
* **metrics:** gauges and histograms of the app's own, and a backslash in a help text is escaped ([a30cf25](https://github.com/LuigiDavideMicca/borgo/commit/a30cf253103b7e4573304b111ef8cb2d4dca2fa1))
* **pwa:** borgo pwa init writes pwa.ts and the worker ([907ba88](https://github.com/LuigiDavideMicca/borgo/commit/907ba88d65cdac38d69b7fc88b8ebf35682f6687))
* **pwa:** pwa.ts, an app installed on a desk and on a phone from one typed file ([bffe6e5](https://github.com/LuigiDavideMicca/borgo/commit/bffe6e557d12ef0a3619885eb8503d314991510c))
* **realtime:** PushEach, SubscriberCount and Coalesce, for a room with thousands of sockets (piazza F49, F50) ([ceace21](https://github.com/LuigiDavideMicca/borgo/commit/ceace2177eb42088017ea59987f4f95d1aba306e))
* **realtime:** subscribe({ shared: true }), one socket for the topics a page holds (piazza F50) ([4a1a843](https://github.com/LuigiDavideMicca/borgo/commit/4a1a8435b22359350b6bbf41c007e55e06232072))
* **saml:** SAML 2.0 sign-in onto borgo's session, a module of its own ([f2ef256](https://github.com/LuigiDavideMicca/borgo/commit/f2ef256d0e877c49b27c80c4b2a5abf411d89ff6))
* **theme:** borgo.SetTheme, themes that follow the hour, and axes such as density ([187a068](https://github.com/LuigiDavideMicca/borgo/commit/187a0688eeecbe979d5f15a238229bc81d26c2d3))
* **uploads:** Open reads a stored file back ([016870e](https://github.com/LuigiDavideMicca/borgo/commit/016870e2ed66abb554c095f862ebffc358d852f8))


### Bug Fixes

* **auth:** a sign-in to an account with no password takes as long as any other ([7119e15](https://github.com/LuigiDavideMicca/borgo/commit/7119e156dc62944701526f24bd7ff7629adbce02))
* **auth:** the count of a right password is given back though its client left, within the store's two seconds ([bac4979](https://github.com/LuigiDavideMicca/borgo/commit/bac49799e7970accc3a1c9818d78f4e1fde52e9b))
* **borgogen:** follow a handler's writes in order, for its statuses and its type ([19186f3](https://github.com/LuigiDavideMicca/borgo/commit/19186f31149eccc2b7ff48def73f25156bfe9ec9))
* **borgogen:** types and names that came out wrong ([250adce](https://github.com/LuigiDavideMicca/borgo/commit/250adce2b61f02c7755ed6e7e17ca1cb653cedcd))
* **build:** a build stopped halfway leaves the last good one in public/assets ([9e81363](https://github.com/LuigiDavideMicca/borgo/commit/9e81363d3b173403a41aca2e49cb214af7db01aa))
* **build:** a refused build leaves public/assets as the last good one left it ([b9fc870](https://github.com/LuigiDavideMicca/borgo/commit/b9fc870684417d8c9e350db9b82566a50932da4b))
* **cache:** a visitor who leaves does not wait for the render of a page being cached ([974dbe7](https://github.com/LuigiDavideMicca/borgo/commit/974dbe7152598a163367dbef7782763025841ae7))
* **cache:** at the render limit a cached page's visitors do not each ask for a render, and a copy rendered again keeps its file ([a5dc6c0](https://github.com/LuigiDavideMicca/borgo/commit/a5dc6c0ddb3ca5dd6d24684a2f0f7632c95ffe60))
* **cache:** the disk keeps the copies the cache keeps, and an outage after a recovery is said ([800fe63](https://github.com/LuigiDavideMicca/borgo/commit/800fe63debe68b4bea5e3f259d28fa681d2131ca))
* **check:** a sitemap or a redirect that cannot be read is a finding ([6714494](https://github.com/LuigiDavideMicca/borgo/commit/67144948642247f133a6179f052e2e8a837c5ef0))
* **cli:** borgogen's warnings are shown, and a long run of them cannot hold it; the site's image leaves sass-embedded out ([65d57da](https://github.com/LuigiDavideMicca/borgo/commit/65d57dad58e0f9cf272748b3186e9672478c9641))
* **client:** a head that throws is the server's page, and a failed page is left by an action's answer ([8df3741](https://github.com/LuigiDavideMicca/borgo/commit/8df3741fa1859855447f27e3603096f8617bdaad))
* **client:** a line break is posted as two characters, as the browser posts it ([c948ad4](https://github.com/LuigiDavideMicca/borgo/commit/c948ad4a3f74b36061f8c576c65b9db91a4fd430))
* **client:** a link or a form to /api is the browser's, and data-borgo-native works on a link ([a13c3f0](https://github.com/LuigiDavideMicca/borgo/commit/a13c3f0f0b50d416f023d9ed3fc7e01498c56b81))
* **client:** a view transition scrolls the page it shows, not the one it leaves ([eb60cb4](https://github.com/LuigiDavideMicca/borgo/commit/eb60cb42c5a49f5c7eaf7b50adc32e4e76111cba))
* **client:** an &lt;a&gt; without href and a button's formtarget are left to the browser ([011132b](https://github.com/LuigiDavideMicca/borgo/commit/011132b236f88338a336540da664db7fd6a3a21a))
* **client:** an action whose answer never came is not sent a second time ([76ee7bf](https://github.com/LuigiDavideMicca/borgo/commit/76ee7bf003af9bf380ffb9db483dd5a4e7330189))
* **client:** fragments as the browser reads them ([c3287e9](https://github.com/LuigiDavideMicca/borgo/commit/c3287e90df2070d7985f96bff59e29fb557e5a86))
* **client:** leaving the page while a form is sent does not flash the lost connection notice ([2179c6a](https://github.com/LuigiDavideMicca/borgo/commit/2179c6a38060d582ab04391bbd0f4d602151d36b))
* **client:** revalidate() keeps what the action said to the page ([4595904](https://github.com/LuigiDavideMicca/borgo/commit/459590478de18559466a48f3d7250ed1d5853114))
* **client:** revalidate() no longer takes away a navigation or a form's answer ([d82e4ee](https://github.com/LuigiDavideMicca/borgo/commit/d82e4ee6fcd856e560a2fbb3a88fdff0372ef50d))
* **client:** the notice of a refused submission closes under the default policy ([7ba9c29](https://github.com/LuigiDavideMicca/borgo/commit/7ba9c29fbf6e172df981aa1979cb51fe9e530624))
* **client:** the shared socket's module is one the browser reaches ([867eaba](https://github.com/LuigiDavideMicca/borgo/commit/867eabae27a19a3ccdadb5eb790e44cbed412a8f))
* **cli:** say that go is missing, not where borgo spawned it ([1dbfb2b](https://github.com/LuigiDavideMicca/borgo/commit/1dbfb2bca43b0baf08843a5dfd623772d5899a77))
* **content:** a long answer of the content worker is no longer cut short on linux ([630312c](https://github.com/LuigiDavideMicca/borgo/commit/630312c4cd7cf951e6a538ba19c5895b52d5ead8))
* **create-borgo:** refuse node_modules as a project name ([3226ed9](https://github.com/LuigiDavideMicca/borgo/commit/3226ed9b20d6233597976554efec40e75fe5daed))
* **cron:** a job keeps to the wall clock across a suspend, and Stop gives every lease back ([0ffea00](https://github.com/LuigiDavideMicca/borgo/commit/0ffea00acbb0fff452c695b2a4752fe99307ceb9))
* **deploy:** read the .env as bun does, CRLF and comments included ([90da032](https://github.com/LuigiDavideMicca/borgo/commit/90da032b9d87781e79aa92a41ad62105fdb56f61))
* **dev:** a file saved while the app is starting is rebuilt ([b27981e](https://github.com/LuigiDavideMicca/borgo/commit/b27981e0610edd7c8b40ddb69689399f497eef93))
* **dev:** renaming, moving or deleting a folder of pages rebuilds the app ([c52fc2f](https://github.com/LuigiDavideMicca/borgo/commit/c52fc2f46685aeb1d89a6413b57b11d00db4470d))
* **dev:** the settings of images.ts are written before the go side starts ([8c39744](https://github.com/LuigiDavideMicca/borgo/commit/8c39744c701bd992f202e10ec6cfa8644f0290bd))
* **doctor:** hoisted packages are installed, and a test file ages no types ([75b95cb](https://github.com/LuigiDavideMicca/borgo/commit/75b95cb6a37ea3b607b7759bc3f800125ef06635))
* **forms:** a line break counts as one character, and a pattern with g judges alike ([4dd8329](https://github.com/LuigiDavideMicca/borgo/commit/4dd8329b0f7b96309d3e0f86d16009b3375e2f33))
* **front:** a body's read deadline ends with the body and counts only the wait ([45d3236](https://github.com/LuigiDavideMicca/borgo/commit/45d32365177407dc6609b743b308d341bb5a5876))
* **head:** an attribute without a value is left out, on the server and in the browser ([8ed0196](https://github.com/LuigiDavideMicca/borgo/commit/8ed0196c6480b6ae5bb98ce0eb0ae41748efa631))
* **i18n:** a select reads its own branches, and a doubled apostrophe inside quotes is one ([929950a](https://github.com/LuigiDavideMicca/borgo/commit/929950a41fb50aa054ae63eebded4e6d396715ca))
* **images:** a picture made and not kept is the answer of everybody who waited for it ([940afea](https://github.com/LuigiDavideMicca/borgo/commit/940afea1ab5e02b462fdadcd1bac23fbdb490465))
* **images:** a store that does not answer is a 503 and not a missing picture ([7b04809](https://github.com/LuigiDavideMicca/borgo/commit/7b04809cab0a3af070db361cec04805bc0e243ba))
* **jobs:** a job taken back and run again is still held, and a queue with no Poll or Logf starts ([6c63e1c](https://github.com/LuigiDavideMicca/borgo/commit/6c63e1c7f1dd1532f3293c14bfc83cc71b8709e4))
* **jobs:** on postgres a claim could take the whole backlog, whatever the workers ([7457307](https://github.com/LuigiDavideMicca/borgo/commit/7457307ea641c7ba2bd185af92d48b93826fa75b))
* **jobs:** the end of a run is written again when the database was away ([a568bb0](https://github.com/LuigiDavideMicca/borgo/commit/a568bb0614891aa9a9aadeed6f96a2a92437ab62))
* **limitpg:** a refusal does not keep the count Forgive gives back, and a limit past 2147483646 is not an error ([9f52742](https://github.com/LuigiDavideMicca/borgo/commit/9f527425f836528b2627aa1ebaf1caf050c8037e))
* **llms:** one page's code fence no longer swallows the pages after it ([457994c](https://github.com/LuigiDavideMicca/borgo/commit/457994cd6e5ec5cb5c5f350e42dfa784b931a015))
* **metrics:** a request cut short is counted and logged, and an interim answer is not its status ([a95c1b5](https://github.com/LuigiDavideMicca/borgo/commit/a95c1b538fae4f3524bdbf1f8baf74b418057edb))
* **migrate:** a comment inside a comment is read as postgres reads it ([ae70e5c](https://github.com/LuigiDavideMicca/borgo/commit/ae70e5c0028ff5743dad17d3879f3341c2d5015f))
* **migrate:** what follows a postgres trigger, and a byte order mark, are read for what they are ([d5075d9](https://github.com/LuigiDavideMicca/borgo/commit/d5075d909c1c962f2fe455b4e3ae6687043a5820))
* **mirror:** a copy brought in uncompressed answers no browser, and a visitor who leaves is no error ([4d7bd25](https://github.com/LuigiDavideMicca/borgo/commit/4d7bd25ff6401064ec3ae55082bbab0e81943b3e))
* **mirror:** after a restart the oldest copy leaves first ([602fe13](https://github.com/LuigiDavideMicca/borgo/commit/602fe132c08eb5e9e2060c5ffd9a7972c33bb5d1))
* **oidc:** keys a provider gives no name, or one name, are each tried ([dbb9d7a](https://github.com/LuigiDavideMicca/borgo/commit/dbb9d7a3deac33de9bd767ac0815bd852f6b3b36))
* **otel:** spans dropped between two warnings are counted in the next ([17f75a4](https://github.com/LuigiDavideMicca/borgo/commit/17f75a47585d8982df9e16912396852d4072eb0a))
* **pwa:** a comment left open in index.html hides the tags after it ([49e35cf](https://github.com/LuigiDavideMicca/borgo/commit/49e35cfe11e8f7356c8a8a7d299a5fec5a3e2b40))
* **pwa:** the stamped worker is written to the build output, and public/sw.js is left as it is ([6abd5de](https://github.com/LuigiDavideMicca/borgo/commit/6abd5deb4decef274d8ae92d600553d6933ae064))
* **realtime:** a handshake or a message in flight sees the shutdown and the Disconnect it crossed ([eae1a8f](https://github.com/LuigiDavideMicca/borgo/commit/eae1a8fffa59cdf63c3f13e2beaccbe8580b2c1b))
* **realtime:** a message still arriving after two minutes is not cut as silence ([4ea02e8](https://github.com/LuigiDavideMicca/borgo/commit/4ea02e86f5c3cd0a5e631ace799369430431e8b5))
* **realtime:** Push and Deliver refuse an event or a topic that is not utf-8, which closed every browser on the topic ([c1e2519](https://github.com/LuigiDavideMicca/borgo/commit/c1e25198a0ed97a1d864e10c5ef6c95bb835be97))
* **security:** a private proxy that BORGO_TRUSTED_PROXIES does not name is counted and said once, the variable set or not ([81adba8](https://github.com/LuigiDavideMicca/borgo/commit/81adba8a8e18ba50d11580c78e84cda3ec314ab2))
* **serve:** a run refused after the bind releases its ports and the registry ([00eee4a](https://github.com/LuigiDavideMicca/borgo/commit/00eee4a9c957d45dcc8988128ee47b01f76bab62))
* **serve:** the boot banner names the address BORGO_HOST listens on ([9e1f5d3](https://github.com/LuigiDavideMicca/borgo/commit/9e1f5d358841bdf7e399714ff161c61710ee65b7))
* **sse:** a flush that failed is told through borgo's own writers, so Send sees it behind Serve ([a9d3059](https://github.com/LuigiDavideMicca/borgo/commit/a9d30595ac2e5cdd2862016e399b2f9b140bf86a))
* **sse:** a HEAD of an event stream ends with its headers instead of holding the connection and a place ([d21bfbf](https://github.com/LuigiDavideMicca/borgo/commit/d21bfbf913a2666082d3479e05343cf468e26712))
* **sse:** Send reports the frame that failed, and a closed connection is not blamed on a middleware ([c22ec64](https://github.com/LuigiDavideMicca/borgo/commit/c22ec64ecc8a3a5d2788bb7d5cba729b74bddc46))
* **ssr:** a page without javascript is spared the client script in the shell's head ([6915652](https://github.com/LuigiDavideMicca/borgo/commit/691565267be31dbc2de76b79ea05254aacf6b1a2))
* **ssr:** a streamed suspense boundary is revealed when it arrives, not with the next one ([af9a563](https://github.com/LuigiDavideMicca/borgo/commit/af9a563d8204ff8b6d69c14937a25ecf6f9201a5))
* **static:** a compressed file says its length, and a 404 says nothing of the file it is not ([7e1e82a](https://github.com/LuigiDavideMicca/borgo/commit/7e1e82acda0b748a21b5ad902c817dbf945c0368))
* **storage:** a put or delete the bucket cut off is sent again, and a compressed file is read whole ([d78bb69](https://github.com/LuigiDavideMicca/borgo/commit/d78bb69fef96a433ce6f0eaad56f0ec26d32c58b))
* **storage:** a put the bucket cut off while its bytes were being written is sent again ([4268208](https://github.com/LuigiDavideMicca/borgo/commit/42682080c4c4c26c98c798b1df45b118316d397a))
* **storage:** a Put with the largest limit there is kept an empty file ([97dbaa2](https://github.com/LuigiDavideMicca/borgo/commit/97dbaa2e595ad6e34de76348b5067ae49b09edbd))
* **theme:** an island that hydrates after a choice of theme reads what its markup says ([03e73b6](https://github.com/LuigiDavideMicca/borgo/commit/03e73b6013464e92b1b4ae355431fa87c62b8f22))
* **theme:** the look kept for hydration belongs to its document ([45bd65c](https://github.com/LuigiDavideMicca/borgo/commit/45bd65c61c9889d65f378e7a46271d03fcf633fc))
* **uploads:** a form behind a broken query left its temporary files, and a store that fails is a 500 ([72476c7](https://github.com/LuigiDavideMicca/borgo/commit/72476c71545799c6cd364fdc28c4da9928b8d48a))
* **uploads:** a form the app parses itself leaves no temporary file ([2bb78a4](https://github.com/LuigiDavideMicca/borgo/commit/2bb78a457b34ed0cf732d1be6fa561550d220cc5))
* **uploads:** Receive refuses a NUL in text, as Bind does ([80057d0](https://github.com/LuigiDavideMicca/borgo/commit/80057d014d72b764ae62cdb2c034fa79a4ace872))


### Performance Improvements

* **bind:** a body without a NUL is looked through once, without spelling out where each string is ([b5db377](https://github.com/LuigiDavideMicca/borgo/commit/b5db377a237dd7703db8e80d9a1f56534d5436ea))
* **boot:** the build's files and the saved pages are read several at a time ([9fe1500](https://github.com/LuigiDavideMicca/borgo/commit/9fe1500f4c2103d56b9268d510b59e7973d79ed5))
* **borgogen:** read the app's packages together, one go list per hop ([db85bc3](https://github.com/LuigiDavideMicca/borgo/commit/db85bc3a389ec8e66871baa31c3f0245568782e1))
* **build:** leave the debug information out of the app's binary ([473e223](https://github.com/LuigiDavideMicca/borgo/commit/473e223a05821d8fbed845e2097a60346ef917f3))
* **build:** the go side is built beside the assets ([5d93336](https://github.com/LuigiDavideMicca/borgo/commit/5d93336dca89564cc16ab05951c8e26940e69d1e))
* **build:** the production binary leaves the debugger's half out ([206b8cb](https://github.com/LuigiDavideMicca/borgo/commit/206b8cbe52dc1737649fd86065502417aa3d2f2e))
* **build:** the steps that ask nothing of each other run together ([8cb78f9](https://github.com/LuigiDavideMicca/borgo/commit/8cb78f9fdae55eafc581fd51b50dd4895a987b8a))
* **cache:** a cached page is replayed with one allocation for its headers ([17890ea](https://github.com/LuigiDavideMicca/borgo/commit/17890ea0f7a40b95d44104ee246d192031cc56e1))
* **cache:** a render is compressed outside the lock every cached page takes ([c87c655](https://github.com/LuigiDavideMicca/borgo/commit/c87c6556dd1ea8ff8fd2e3c37094dcaa692f8f46))
* **cache:** an invalidation reads its path once, not once per copy ([8aa1824](https://github.com/LuigiDavideMicca/borgo/commit/8aa1824d08518d1909d96cafab513262c556802f))
* **check:** a slow page holds one place of the crawl, not all of them ([cbed147](https://github.com/LuigiDavideMicca/borgo/commit/cbed14733a73c9030e2326210a9f008dd4e01910))
* **client:** a production bundle holds no dev channel, and each entry can ship only its own ([f529673](https://github.com/LuigiDavideMicca/borgo/commit/f5296739f9547b8469b2cf9131b570061273d6ea))
* **client:** a props fetch that a later navigation overtook is aborted ([ed9f34d](https://github.com/LuigiDavideMicca/borgo/commit/ed9f34d709dc90ee6b579414ac20a6c5e0a06940))
* **client:** the links on screen ask for each page's chunk once ([9041022](https://github.com/LuigiDavideMicca/borgo/commit/90410225f3fac943752ef467b53c6841591aae9e))
* **client:** the package says it has no side effects, so a page ships only what it uses ([b85109b](https://github.com/LuigiDavideMicca/borgo/commit/b85109bd6294664980564321282be8ff761d5594))
* **create-borgo:** the sass compiler stays out of the production image ([89bc6ac](https://github.com/LuigiDavideMicca/borgo/commit/89bc6ac06a7f9cc6713944b10ebd22dcfaddd439))
* **export:** render eight pages at a time ([7c26ef4](https://github.com/LuigiDavideMicca/borgo/commit/7c26ef451b463d2ec29f8ff17e347695c53b0bb5))
* **images:** a picture is resized with the rows it needs in memory and not all of them ([f91160f](https://github.com/LuigiDavideMicca/borgo/commit/f91160f6ad300dc0fe1f1a61fb9fd8cbdf076a3a))
* **images:** a visitor who has the picture is told so without its being read from the disk ([65fdf76](https://github.com/LuigiDavideMicca/borgo/commit/65fdf7698ce5a28815b4529ce17ca3f1ae1c235c))
* **jobs:** looking for what is due reads the index and not the whole backlog ([277d4d7](https://github.com/LuigiDavideMicca/borgo/commit/277d4d7847a69d9f8c5392045f61c62c285f96a3))
* **mirror:** a copy read back at boot is held in memory once asked for, and the disk is written after the visitor's last byte ([d90124a](https://github.com/LuigiDavideMicca/borgo/commit/d90124a55941e5580e2abe2259e9590b44247f08))
* **observe:** a third fewer allocations for a request that is counted, traced and logged ([2bda89a](https://github.com/LuigiDavideMicca/borgo/commit/2bda89a9b10b97ff29824440b4c2f93668b54b03))
* **realtime:** a browser's message is one read of its socket instead of three ([5d50131](https://github.com/LuigiDavideMicca/borgo/commit/5d50131a8ecfb4afd0c6c3267aeec3c3d59a47bb))
* **realtime:** a browser's message is read as it was: reading ahead cost every idle socket 2 KB of stack ([9da51d4](https://github.com/LuigiDavideMicca/borgo/commit/9da51d49ced6c421b2773372ef7e4481229187e2))
* **realtime:** an event is encoded once, into the frame its sockets share ([9e56624](https://github.com/LuigiDavideMicca/borgo/commit/9e5662420bb5a41816f97b19ac676c6f2aa334ac))
* **realtime:** the code behind subscribe({ shared: true }) is fetched by the first page that asks for it ([2e33309](https://github.com/LuigiDavideMicca/borgo/commit/2e3330917ba4ae2436cd8ad82675cf036f750368))
* **router:** a pattern is split once, not by every request ([8938de2](https://github.com/LuigiDavideMicca/borgo/commit/8938de2365a38f4992f7b5ba1994f07f75fdd7a6))
* **sse:** a hub sends the events that waited for a client in one flush ([12fa106](https://github.com/LuigiDavideMicca/borgo/commit/12fa106d49076cb13c027f32fb1f5e4cdd8116f9))
* **start:** env.ts is read in the process that serves ([f512824](https://github.com/LuigiDavideMicca/borgo/commit/f5128245d97adcf56e2b369f66c302da51231536))
* **static:** a file from memory takes half the allocations, a 304 a third ([c564cc0](https://github.com/LuigiDavideMicca/borgo/commit/c564cc0ea2a3d8cc5dec588612b2ecb1ffbeb273))

## [1.5.0](https://github.com/LuigiDavideMicca/borgo/compare/v1.4.2...v1.5.0) (2026-12-17)


### Features

* borgo.LogContext logs with a context's request and trace ids ([23e5b5a](https://github.com/LuigiDavideMicca/borgo/commit/23e5b5a436e054c07f5032d62dcbb257b200177b))
* **borgogen:** record each route's query, success statuses and session in .borgo/api-routes.json ([9a574b2](https://github.com/LuigiDavideMicca/borgo/commit/9a574b204b4496d4828a8e0830b5e86ed8458efa))
* **oidc:** back-channel logout, a second step after the provider, and the provider's tokens ([0abef90](https://github.com/LuigiDavideMicca/borgo/commit/0abef90334661c23d1a975ae080dca046dc9c80e))
* Uploads.Prefix, SaveAs for a file's copies, and Save with a context ([508b7e3](https://github.com/LuigiDavideMicca/borgo/commit/508b7e3a44d8a9068f0e9f7c458b3a21bc4380a4))


### Bug Fixes

* a handshake count past an int is held at the largest one, and the token's script string escapes what ends a script ([e20659f](https://github.com/LuigiDavideMicca/borgo/commit/e20659f1aa82ad3b8762ac7a87f9d6ca28911b3c))
* a NUL character in a text field is refused at binding, as 400 naming the field ([8855077](https://github.com/LuigiDavideMicca/borgo/commit/8855077a1d4af4658a47aa612211ddda6bc60c60))
* a refused /ws handshake writes a short line, one a client in ten seconds and ten a second in all ([f805041](https://github.com/LuigiDavideMicca/borgo/commit/f80504178cf505d4902202598613a53508209e7d))
* a route that holds the database pool no longer stops every other route, through borgo.PoolConn ([c710cc0](https://github.com/LuigiDavideMicca/borgo/commit/c710cc01ce6f132e822ff36691218fb671211fee))
* **cron:** NewStore refuses a nil database where it is called ([cb9c21d](https://github.com/LuigiDavideMicca/borgo/commit/cb9c21dcb87a6e1759f638d7a79a2bbcb935d3fa))
* logout can end a session the app keeps on the server, through Auth.OnLogout ([616cee3](https://github.com/LuigiDavideMicca/borgo/commit/616cee340558ae380d3d263d0ef0ea0c2779e396))
* one client address and one session open only so many websockets a minute, and an address holds a thousand ([34d1977](https://github.com/LuigiDavideMicca/borgo/commit/34d197754dd62b947ce5c58713bac3478184b9bc))
* the csrf token a page carries is masked afresh in every response, against BREACH ([06ab80e](https://github.com/LuigiDavideMicca/borgo/commit/06ab80e0755ed3c27af1176ce92559bceac56a9a))
* the handshake count is bounded by what an int holds on a 32-bit build ([2e1f4b8](https://github.com/LuigiDavideMicca/borgo/commit/2e1f4b8f0eb1b06270536c01a82d37c2ce473cb7))
* X-Forwarded-For is believed from loopback alone unless BORGO_TRUSTED_PROXIES names more ([08fffe8](https://github.com/LuigiDavideMicca/borgo/commit/08fffe844d6e25e4d810ab3d9a02f0e8bc84df79))

## [1.4.2](https://github.com/LuigiDavideMicca/borgo/compare/v1.4.1...v1.4.2) (2026-12-16)


### Bug Fixes

* a number field refuses a long run of digits at once ([ee6c8ee](https://github.com/LuigiDavideMicca/borgo/commit/ee6c8eeaff4338225b1ecbb9b3cf1f79b78a7968))
* a slow client is cut, and one address holds 64 bodies at once ([d80a82a](https://github.com/LuigiDavideMicca/borgo/commit/d80a82aef98aef5984de17f6c6e6e5b68beb9831))
* an unset SESSION_SECURE follows an https BORGO_ORIGIN ([1e7f372](https://github.com/LuigiDavideMicca/borgo/commit/1e7f372fca2dcbb90a4a0278abfb71f3c62d1a98))
* Go 1.27.5 is the floor, and ci reads the repository and nothing more ([aaf65ed](https://github.com/LuigiDavideMicca/borgo/commit/aaf65ed33670cb6188dd4c917161ff0fd4ef0c2e))
* on a mac a guarded file is served under its one name too ([4370e72](https://github.com/LuigiDavideMicca/borgo/commit/4370e72d6277496db280d883e86d7eebbb47b815))
* the page copies kept on disk are the owner's alone ([67e9e04](https://github.com/LuigiDavideMicca/borgo/commit/67e9e04bfd9db082738ec1783f492ce717b17dcb))
* the render service reads slashes and svg comments in linear time ([d4d35b2](https://github.com/LuigiDavideMicca/borgo/commit/d4d35b214a9b6226a0c83b090a251eb760f03a32))

## [1.4.1](https://github.com/LuigiDavideMicca/borgo/compare/v1.4.0...v1.4.1) (2026-12-10)


### Bug Fixes

* /_theme answers 405 to every method that is no POST, where a GET went on to the router ([234ee37](https://github.com/LuigiDavideMicca/borgo/commit/234ee37401c9e481351469dc470bc08565711ece))
* /metrics, /healthz and /readyz answer on their exact address, and no other spelling of it ([7f127e0](https://github.com/LuigiDavideMicca/borgo/commit/7f127e0859dcddb7c875c3881c790a9893cf027f))
* a _404.tsx that exports revalidate is kept by the front, one copy per site, language and theme, for every address no route answers ([68f99c0](https://github.com/LuigiDavideMicca/borgo/commit/68f99c0da85eb869946b1601d855d05304c5c959))
* a cache key's label reads its language and theme before it is made safe for a log ([a87384d](https://github.com/LuigiDavideMicca/borgo/commit/a87384da4871a00362c0a6cd526764ad58bb93bd))
* a cached copy asked for through a mirror is rendered for the scheme it is keyed on ([560fe31](https://github.com/LuigiDavideMicca/borgo/commit/560fe3109a2a9b92aa6e227258558f142e574f7c))
* a file of the build that is not there is answered 404 by the front, without a render of the app's 404 page ([76d6f78](https://github.com/LuigiDavideMicca/borgo/commit/76d6f78096dfb76887947fe8b924de8f7d9fac3d))
* a head may name the icon, the home-screen icon and the manifest of its site, as docs/sites.md said it could ([fce2703](https://github.com/LuigiDavideMicca/borgo/commit/fce270397cae18c78e293c946901af71a6b1ddb7))
* a mirror keeps 16 copies of a page's undeclared queries and keys a page on the query it declared, as the origin does ([69e00cb](https://github.com/LuigiDavideMicca/borgo/commit/69e00cbed833d10c8bfeb6190fedae65b5606042))
* a mirror learns a page's declared query from shared answers alone ([bdaabd7](https://github.com/LuigiDavideMicca/borgo/commit/bdaabd702737f6496a4df6c9ef16b93e0f8aa9ea))
* a package named in shared of client.config.ts is one module for the islands and the entries of client/, not a copy in each bundle ([cd79607](https://github.com/LuigiDavideMicca/borgo/commit/cd796075ba21bd4d48b1c03ccf1410505aef1ad6))
* a proxy the app does not trust is said once, and counted on /metrics: every visitor behind it shares one client's limits ([2ee7248](https://github.com/LuigiDavideMicca/borgo/commit/2ee7248e294d05540f9b8998d398df9af4bc17e4))
* an address that sends /metrics wrong tokens is refused for the rest of its minute ([5e0d96f](https://github.com/LuigiDavideMicca/borgo/commit/5e0d96fbdff3c98af41723d886ae97d625c86044))
* an app with a middleware.ts keeps no 404, and the security spec tests eval from the page's own task ([3c21cb9](https://github.com/LuigiDavideMicca/borgo/commit/3c21cb95fdb5b0124acc70d70d21c193a8dcfb90))
* **check:** --fragments says whether a link to a missing section is an error, a warning or not read ([e51dc13](https://github.com/LuigiDavideMicca/borgo/commit/e51dc13a4e5ce623bdca4cfcf0f7e7691ff1d47e))
* **check:** an address the proxy answers can be left out, a link to a section is held to the page's ids, and one site of several is asked for by name ([a596a5e](https://github.com/LuigiDavideMicca/borgo/commit/a596a5ebd5bde594573e28c71cbfa3638c90e6de))
* **content:** a collection may be data - JSON, YAML and TOML files as entries, checked by the schema - and a field may name an entry of another ([4b0ca8d](https://github.com/LuigiDavideMicca/borgo/commit/4b0ca8d10e4936aed8a2b09e47255e8a4299f0f5))
* **content:** a collection may be one file, one file many entries, and one site's; a fence keeps its info string and a link out its rel ([eb00fb3](https://github.com/LuigiDavideMicca/borgo/commit/eb00fb353c3617364ecfd0f4e6d94e0d87d3bbcd))
* every compose file quotes the interpolation that carries a message, and a test parses each one as YAML ([b7d0b9e](https://github.com/LuigiDavideMicca/borgo/commit/b7d0b9eb7f066de9939237030a3dfae7cce63758))
* every name borgo states between its processes is dropped from a client's request at the door, and X-Real-IP from a peer that is no trusted proxy ([82b775b](https://github.com/LuigiDavideMicca/borgo/commit/82b775b581febfd73542ecea30148da2abbd2f9e))
* no query reaches a log line, a note of the cache is said once per route, and an address past BORGO_MAX_URL is refused 414 at the door ([f2cf97b](https://github.com/LuigiDavideMicca/borgo/commit/f2cf97b9c1d971935a3ef4a58481b5df63fe1a66))
* no source map is served in production, and under api/middleware.go a file is served under the one name it has on disk ([39d51e5](https://github.com/LuigiDavideMicca/borgo/commit/39d51e5d9f9a5c7953b2407349fdbed5d0c84498))
* one client address holds at most BORGO_MAX_CONNECTIONS_PER_CLIENT event streams and websockets ([c1d26bc](https://github.com/LuigiDavideMicca/borgo/commit/c1d26bc6d0e0648026cc7916366846b012660ba3))
* shared takes a module of the app by its file, and islands: true compiles what an island imports with the plugins of client.config.ts ([e2d12b7](https://github.com/LuigiDavideMicca/borgo/commit/e2d12b71a746943095aeac8674434862e57a3e4f))
* the access log names /metrics, /healthz, /readyz, /_vitals and /ws by their own names, beside a page with a parameter at the root ([4daa37b](https://github.com/LuigiDavideMicca/borgo/commit/4daa37b4bc52183de69c9b254a4db9b4c0c4f931))
* the copies of a query a page declared are not among the few, and the bounds of 1.4.1 are documented with the variable that moves each ([10893ef](https://github.com/LuigiDavideMicca/borgo/commit/10893ef72d1ae569ed40f20324f8c4441fd1242b))
* the page cache counts bytes, a page keeps few copies of its queries and they go first, and a page may say which names of the query it reads ([d18ec35](https://github.com/LuigiDavideMicca/borgo/commit/d18ec35d9781ddbb93b8d98fc6c5dba0c95461ae))
* the render service is asked for at most BORGO_MAX_RENDERS pages at once, the rest wait a moment or are told to come back, and what needs no render is served meanwhile ([fca491d](https://github.com/LuigiDavideMicca/borgo/commit/fca491d638b3b7cfe26fdd7013480d08e3d0fcce))
* the title, the summary and the details of llms.ts may be async, as its sections are ([b0a5170](https://github.com/LuigiDavideMicca/borgo/commit/b0a51706bd90681b7f5967efa9cc46fabe8293af))
* theme.ts may carry over a choice an older toggle kept in localStorage, once, and repaint the other tabs ([e805767](https://github.com/LuigiDavideMicca/borgo/commit/e805767bf8c57a03f53780886089ece6d409842e))
* with BORGO_RENDER_DOWN_EXIT the front exits when the render service has stayed down that long, for the restart policy to take over ([7554283](https://github.com/LuigiDavideMicca/borgo/commit/75542831d95cf465b91a1de7e0cbff757f32f1be))

## [1.4.0](https://github.com/LuigiDavideMicca/borgo/compare/v1.3.0...v1.4.0) (2026-12-09)


### Features

* /_image, a picture of public/, images/ or the store resized on request, within images.ts's widths and formats ([e2d4d3f](https://github.com/LuigiDavideMicca/borgo/commit/e2d4d3f193ec3b98389c2ea87b3518cccfe7582f))
* /_theme is a reserved path in an app with theme.ts, and the docs say why it is not behind middleware.ts ([010468d](https://github.com/LuigiDavideMicca/borgo/commit/010468d92a9f13dbb586bfd7d2f3e17936c8549b))
* a card draws a family at the weight it asks, from static card files of fonts.ts, and borgo font add --card-weights downloads them ([985cf79](https://github.com/LuigiDavideMicca/borgo/commit/985cf79ad61f07e5028ed19e908310ef943326d1))
* a client navigation runs inside a view transition ([e654bad](https://github.com/LuigiDavideMicca/borgo/commit/e654bad6b7f56e6d01fb918630e1b5fcd3c7738c))
* a mirror keeps what the origin shares, near the visitors, and forwards the rest ([329be30](https://github.com/LuigiDavideMicca/borgo/commit/329be30a8a5228d274b7b83e3ecc4583e081d2fb))
* a page adds sources to the policy of its own documents ([125f9e7](https://github.com/LuigiDavideMicca/borgo/commit/125f9e733fe929b6c8a93096f333344bdc69d7a3))
* a page or a layout loads client entries by name with its scripts export ([5c4dde1](https://github.com/LuigiDavideMicca/borgo/commit/5c4dde118bc9a6cfb2e14acb8ec4c000d40ad879))
* a page's head is told the origin the app runs under ([d6666ad](https://github.com/LuigiDavideMicca/borgo/commit/d6666adfad42cf4b15f0eeccc115b74eb0286a29))
* a production boot says when the origin its links are written under is plain http or this machine ([1235d21](https://github.com/LuigiDavideMicca/borgo/commit/1235d216dba1c736193020eafaa515952000907e))
* a redirect may leave the query behind, keepQuery: false ([5747dbd](https://github.com/LuigiDavideMicca/borgo/commit/5747dbddc405a533e9144f4512693181687d455a))
* a site's names share one cached copy, rendered under the site's origin ([a99762d](https://github.com/LuigiDavideMicca/borgo/commit/a99762dfa71f6e2c0dcd3883aaf0d7d54c52d838))
* a W3C trace from the front through the render service to the api, Server-Timing, and spans to an OTLP collector ([d61806a](https://github.com/LuigiDavideMicca/borgo/commit/d61806ad59ea676a56719ef9f3243fb04f48c585))
* Auth.LimitStore counts failed sign-ins in a store instances share, with LimitForgiver to give a right one back ([6695dcb](https://github.com/LuigiDavideMicca/borgo/commit/6695dcb92507ebe20d026a194b98f01ddbd8277b))
* borgo check crawls a production build for broken links, chains, a missing head, and phone-width overflow ([9245eaa](https://github.com/LuigiDavideMicca/borgo/commit/9245eaa80d10e28aeb9c1d9cff5015899ae131ac))
* borgo doctor checks the bun borgo runs on, and dev and start name one below the floor ([e215c3e](https://github.com/LuigiDavideMicca/borgo/commit/e215c3e9c9fa51c1b389f825aad5802681e5aea5))
* borgo export refuses an app with localePrefix "never" unless --language names the one language to write ([dc0a11e](https://github.com/LuigiDavideMicca/borgo/commit/dc0a11e25e6c11cd94e5ec8bf363a23197df567e))
* borgo migrate status and up, the app's own binary asked about its database ([fd1673d](https://github.com/LuigiDavideMicca/borgo/commit/fd1673ddf0517d38c42bdc19079d4554e08f0e9d))
* borgo mirror starts the app's binary as a mirror, and cmd/borgo-mirror is one with no app in it ([2644d3d](https://github.com/LuigiDavideMicca/borgo/commit/2644d3d2a5aa2473fbf05ad6643b60d9d8921ecf))
* borgo start names the client variables that differ from what the build froze ([7c78d0a](https://github.com/LuigiDavideMicca/borgo/commit/7c78d0a6edf57ed76c3fb0f585a8ac961a686ffb))
* BORGO_CDN lets a cdn keep the shared pages, and BORGO_ASSET_ORIGIN serves the build's files from one ([d590a10](https://github.com/LuigiDavideMicca/borgo/commit/d590a10d7ff80db69a373e257e0a0189506ce859))
* BORGO_CRON=0 serves without the schedule, and borgo export sets it ([3d0d10a](https://github.com/LuigiDavideMicca/borgo/commit/3d0d10ac86e2bbb659273b812f5dfae028b5eca2))
* BORGO_ORIGIN gives the sitemap, the feeds and the cards their origin where the app runs ([ab2a8cb](https://github.com/LuigiDavideMicca/borgo/commit/ab2a8cb215aab41fa27fdfdc6b4dc4e3e6a8f843))
* BORGO_VITALS, web vitals from real visitors as histograms on /metrics ([f5e945b](https://github.com/LuigiDavideMicca/borgo/commit/f5e945bc642ded8efe7f7ae8ccc67380fbfb0464))
* borgo.Cron, work on a schedule, stopped with the server ([0c0d6b3](https://github.com/LuigiDavideMicca/borgo/commit/0c0d6b33cbe265d2164203d04da40835a393cd4d))
* borgo.Revalidate and RevalidateTag reach the cdn as a purge ([4cedbb8](https://github.com/LuigiDavideMicca/borgo/commit/4cedbb8c8dc3ab78f80d2de74862018d60e9fea8))
* client navigation and borgo dev step aside for a page with client entries ([f2daf9f](https://github.com/LuigiDavideMicca/borgo/commit/f2daf9f97a2bae95327d362cfbeaa9a143d0a76b))
* content.llms gives llms.ts a link per entry, its Markdown the text of llms-full.txt ([068eda1](https://github.com/LuigiDavideMicca/borgo/commit/068eda1929d49dd64f8a7102326f28555e10c8a4))
* content.ts renders folders of Markdown at build, checked by the app's schema, and loaders read them through content ([9cb0388](https://github.com/LuigiDavideMicca/borgo/commit/9cb03880100494694094e51456daf4bd0d48611c))
* create-borgo has a site template, a public website rather than an app ([f0df360](https://github.com/LuigiDavideMicca/borgo/commit/f0df36008dac729779331fb496b7de1fd94bc006))
* each file of client/ is an entry the build bundles, with the plugins of client.config.ts ([ed671d9](https://github.com/LuigiDavideMicca/borgo/commit/ed671d9f2b7daac44bd845f080e268af6f3db218))
* each mirror has a key of its own, and misses that arrive together share one fetch ([0cb0be6](https://github.com/LuigiDavideMicca/borgo/commit/0cb0be65b4cd962324756003ee23f5091ca60259))
* head.jsonLd, structured data written as escaped ld+json blocks by both halves ([947f3f9](https://github.com/LuigiDavideMicca/borgo/commit/947f3f9cc25672bd35b98a268034867dcedf4a63))
* headingIds "ascii" gives a collection's headings the ids a hand-written slugify gave them ([5965afa](https://github.com/LuigiDavideMicca/borgo/commit/5965afa69820f72534955747763113797e792e3b))
* href, typed page links checked by tsc against .borgo/page-routes.d.ts ([978e295](https://github.com/LuigiDavideMicca/borgo/commit/978e29541d4985737a0700638865262db3ebff58))
* i18n.ts with localePrefix "never" puts no language in any address, and the front decides each request's, borgo.SetLanguage first ([0de4cd6](https://github.com/LuigiDavideMicca/borgo/commit/0de4cd6de805f9d78754bbf1d4b5180a06de406f))
* i18n.ts's detect sends an address with no language to the visitor's ([171b5ba](https://github.com/LuigiDavideMicca/borgo/commit/171b5ba52f4f83e4dcdacd7edc85593d2fe00d2e))
* imagecodec is a module of its own, its codecs pinned and checked, and a mirror keeps a picture of /_image ([b705bc3](https://github.com/LuigiDavideMicca/borgo/commit/b705bc37bc8997abb800012ae6646d2694aea605))
* images.ts runtime turns /_image on, and &lt;Image&gt; takes a picture named at run time ([3c371b8](https://github.com/LuigiDavideMicca/borgo/commit/3c371b801ef6f7251197a163c6455c86ab3adfac))
* jobs runs on sqlite too, with a visibility timeout of its own per kind ([79c420a](https://github.com/LuigiDavideMicca/borgo/commit/79c420aff22025e19a6ef1117c2924671d90449b))
* LimitWith keeps a limit's count in a store, and limitpg shares it between instances on Postgres ([51d1e19](https://github.com/LuigiDavideMicca/borgo/commit/51d1e1970e4616870c3d547b868b744e448c55f8))
* llms.ts writes /llms.txt, and /llms-full.txt with full, as the sitemap is written ([ab32b8a](https://github.com/LuigiDavideMicca/borgo/commit/ab32b8a185eae94c21fae744c8e64a6a8718411e))
* named actions, typed form input and useActionPending ([7d173dc](https://github.com/LuigiDavideMicca/borgo/commit/7d173dc4414cda08a990bc7a2ec9bdf7324eaebe))
* **oidc:** sign-in through an OpenID Connect provider onto borgo's session, from piazza's ([b7f7349](https://github.com/LuigiDavideMicca/borgo/commit/b7f73497c547e271fe469f884bbd52724fd82c31))
* package migrate, the runner the full template and piazza ran, for postgres and sqlite ([59fcd99](https://github.com/LuigiDavideMicca/borgo/commit/59fcd99790c9e2ee881b1c7aedcca439fbfd10cd))
* redirects.ts moves hosts and spells the trailing slash ([28dbb83](https://github.com/LuigiDavideMicca/borgo/commit/28dbb8360e296d4944379aa0dd5fe6db5b9a2ad6))
* sitemap.ts serves an IndexNow key, and borgo indexnow sends what changed in the deployed sitemap ([4fe7101](https://github.com/LuigiDavideMicca/borgo/commit/4fe7101f4c4f912c5d45bfac677f1bbffaebb33a))
* sites.ts, more than one site from one process ([b47ae86](https://github.com/LuigiDavideMicca/borgo/commit/b47ae8627c5d80b786334b52bd9fdc96aff24a29))
* **site:** the site runs on borgo 1.3 and uses what it added for a public site ([e9cb3c6](https://github.com/LuigiDavideMicca/borgo/commit/e9cb3c65d26eda5ecb857aa26bfcef134692a65a))
* **storage:** a Store for an app's files, on a disk or in an S3-compatible bucket ([4bfcc56](https://github.com/LuigiDavideMicca/borgo/commit/4bfcc56427dbb5e69de137f6f406d4232257c679))
* the full template migrates with borgo/migrate, and its main answers borgo migrate ([e04f4af](https://github.com/LuigiDavideMicca/borgo/commit/e04f4af92d74893441616042e7589abe9b7353e5))
* the hosts hold from the first request, BORGO_HOSTS=off, and a canonical name of BORGO_ORIGIN ([106f577](https://github.com/LuigiDavideMicca/borgo/commit/106f57712321d431899bcc50a1798c263853b756))
* the render service fills {asset-origin} in an operator's BORGO_CSP too ([99a144d](https://github.com/LuigiDavideMicca/borgo/commit/99a144d9164f96a34b5eb015f2970a71d141c605))
* the render service writes the build's files under BORGO_ASSET_ORIGIN ([247b66c](https://github.com/LuigiDavideMicca/borgo/commit/247b66c9c9f90c4a49f81dd833c354032720060d))
* theme.ts paints every page in the visitor's theme from the first byte, and a cached page keeps one copy per theme ([ef9347e](https://github.com/LuigiDavideMicca/borgo/commit/ef9347e617cb9e29648d0dc9f469e99c52d23649))
* under detect, x-default is the address with no language ([193b874](https://github.com/LuigiDavideMicca/borgo/commit/193b874522559d1cc43eab8ef071c8736ac9c2a1))
* Uploads stores through a storage.Store, receives a form as it streams, and signs an address ([92ab6ca](https://github.com/LuigiDavideMicca/borgo/commit/92ab6cabd482ddeb0060dff8af747c138c28b6f3))


### Bug Fixes

* /_image asks the middleware about a guarded file of public/, and has one address ([a46486c](https://github.com/LuigiDavideMicca/borgo/commit/a46486c53dbff35c9337350dfca042e9d8d4ea32))
* /_image shows a picture under the name it has on disk, on a disk that folds case too ([84bc41b](https://github.com/LuigiDavideMicca/borgo/commit/84bc41b7b8da9bcba2e1c694e14f5611ffb1ff67))
* /_vitals reads Origin where no fetch metadata is sent, and a limit's store has two seconds to answer ([ac40977](https://github.com/LuigiDavideMicca/borgo/commit/ac409773497641d5f2927ab3de968f67bdf198d1))
* a body that is not a form, posted to a page's action, is a 400 and not a _500 with a stack trace ([9cd377b](https://github.com/LuigiDavideMicca/borgo/commit/9cd377b2b1f453d1c8684d508ede11728ba8fb70))
* a card reads a font file as the build does - the file a link leads to, a regular file, the size measured - and a missing one is its refusal ([f8ad7e8](https://github.com/LuigiDavideMicca/borgo/commit/f8ad7e8b59d0228188396e139c45fc9840f66cf5))
* a cdn that fails every purge is a log line every ten seconds, not one per attempt ([94f5dda](https://github.com/LuigiDavideMicca/borgo/commit/94f5dda84c2a7b5f14cb6491b4756dd8959060f0))
* a client entry may import borgo-framework again - csp.ts is a module the browser runs ([b0e2600](https://github.com/LuigiDavideMicca/borgo/commit/b0e26005b1e1a5838ec25fc8776731e5871e4784))
* a held file whose mode changed, and an indexed symlink retargeted outside public/, are not served ([80abfab](https://github.com/LuigiDavideMicca/borgo/commit/80abfab0f879ad91572b251c2df5aec137093bac))
* a manual page is given to a mirror only where every purge reaches the mirrors ([5cd1902](https://github.com/LuigiDavideMicca/borgo/commit/5cd190266024085760d6cc8f6a0e2c87b1dbeb54))
* a mirror asked by a mirror answers 508, the loop of a BORGO_MIRROR_OF that resolves to a mirror ([dc4cba3](https://github.com/LuigiDavideMicca/borgo/commit/dc4cba3d5a7c7fa8cc9735751de9666690770980))
* a mirror fills only from cookieless requests, bounds what it holds, and believes no file it did not seal ([6440c07](https://github.com/LuigiDavideMicca/borgo/commit/6440c070d4cadfa9d3887c4066803390d0d691ab))
* a page a cdn keeps hashes only the scripts its own nonce allowed ([4a7436d](https://github.com/LuigiDavideMicca/borgo/commit/4a7436d4255cdf87c1677c6a63aee2451265b8fd))
* a page request with a head bun will not read is a 431 from the front, not a 503 saying the page service is down ([3145de4](https://github.com/LuigiDavideMicca/borgo/commit/3145de48efd5de21b8c408ca1f135462902ce249))
* a page with hydrate = "visible" preloads the entry's chunks only, not its own ([89c21cf](https://github.com/LuigiDavideMicca/borgo/commit/89c21cf2f086c0765e23df82c44f91d525ac0183))
* a page's own sources keep a cdn copy's hash swap exact ([d22e075](https://github.com/LuigiDavideMicca/borgo/commit/d22e07527adcb39f808acb4aebb2452f0a9c0bbc))
* a page's sources are visible ascii, loopback is borgo dev's, and the boot asks Headers about the policy ([4b91637](https://github.com/LuigiDavideMicca/borgo/commit/4b91637d7cee63e8462afc82c0e23e69c65d800d))
* a page's style hash no longer switches off the policy's 'unsafe-inline' ([465f3b4](https://github.com/LuigiDavideMicca/borgo/commit/465f3b44057447e99907ef1da57be12f91491d86))
* a process BORGO_SITE pins purges that site's origin alone ([11ebb2f](https://github.com/LuigiDavideMicca/borgo/commit/11ebb2f704716f1b36ea288d322b5052e0a027ba))
* a store that last ran a job long ago is caught up in one step, not ten thousand at a time ([de15e50](https://github.com/LuigiDavideMicca/borgo/commit/de15e503d761b7d38ae79917572323b3c0a64ab7))
* a trace holds across the internal listener, the mirror hop and a shared render ([b4e3a0d](https://github.com/LuigiDavideMicca/borgo/commit/b4e3a0d3b1bbd5badbfe4dd075e121ad3980d739))
* a translated content entry builds, and is in the sitemap, under localePrefix never ([b00b6f1](https://github.com/LuigiDavideMicca/borgo/commit/b00b6f12a862f5ea1452bad888e8ed9f14b7e790))
* a visitor who leaves before the page answers is a 499, not a render service that did not answer ([1c6c6f4](https://github.com/LuigiDavideMicca/borgo/commit/1c6c6f440eccfbd4fbefd3f1add546f884c92fe2))
* a woff's declared total is refused before any table is inflated ([a147bb0](https://github.com/LuigiDavideMicca/borgo/commit/a147bb0a09b174c4ff9af11ffca89004168dbd4a))
* an answer a cache may store carries no Server-Timing and no request id ([c290ff7](https://github.com/LuigiDavideMicca/borgo/commit/c290ff7b6d3c77e9ffdb92fd5a288fc6d65977bd))
* an app without api/ gets the api types of no routes, and a template's typecheck generates them first ([d7bcd9b](https://github.com/LuigiDavideMicca/borgo/commit/d7bcd9b63d76a46076a0499fe8b925738d8cdee5))
* an entry may not reach server code, nor a define the environment, and the record holds files alone ([f2aa8ad](https://github.com/LuigiDavideMicca/borgo/commit/f2aa8ad96a49e73b0be36f412eefe8f7a3674995))
* an event stream whose writes cannot take a deadline says so, once ([52f0ca7](https://github.com/LuigiDavideMicca/borgo/commit/52f0ca7796bc9605cd69aa3eee1dc8d6e88267d1))
* an exported page takes the visitor's theme from the cookie before it hydrates ([111ac1d](https://github.com/LuigiDavideMicca/borgo/commit/111ac1df1b223bc5d58f31b496d1e4fa75f52728))
* an island inside a component gets the islands entry on every page that draws it ([88d6db0](https://github.com/LuigiDavideMicca/borgo/commit/88d6db0e0ae7eba74665b7a577a9cd9ba77e90a1))
* borgo export --language tells its api the language, so a handler a loader calls reads it ([e2633a3](https://github.com/LuigiDavideMicca/borgo/commit/e2633a3b4a33a7dcd1e959e0cdfe5a08114d05ad))
* borgo indexnow gives every request a deadline, stops a body at its limit, and reads the sitemap in linear time ([f2c23d3](https://github.com/LuigiDavideMicca/borgo/commit/f2c23d36122333928d7e0532c0b19133cd2b2de6))
* borgo mirror hands its pid to the binary, which exits with it as under start ([d7b3f4d](https://github.com/LuigiDavideMicca/borgo/commit/d7b3f4d22babe80ba74a9997fd24d28e9aa1301e))
* **check:** an address is read as a browser reads it, and a crawl that dropped a link says so ([b4eed88](https://github.com/LuigiDavideMicca/borgo/commit/b4eed88fe01274c73171ae2d898f3f37e5f524e4))
* content addresses end in the slash redirects.ts's trailingSlash says ([f58ed56](https://github.com/LuigiDavideMicca/borgo/commit/f58ed56e97d1037fe9a04d843a6bc31296ef1175))
* content's raw HTML mounts no island, closes nothing of the page, and its frontmatter and addresses are refused where they hide something ([b4c05bb](https://github.com/LuigiDavideMicca/borgo/commit/b4c05bbd9297af4071c03f80283ceb80ca97a2c0))
* **create-borgo:** the base and full templates pass borgo check --strict as they are made ([435e2b6](https://github.com/LuigiDavideMicca/borgo/commit/435e2b6a86dd93449b94adc592958649b5084561))
* **create-borgo:** the site template passes borgo check --strict as it is made ([35d5db5](https://github.com/LuigiDavideMicca/borgo/commit/35d5db5530b61641423cb9317031e0e698d33af8))
* **create-borgo:** the templates write their addresses under BORGO_ORIGIN, not a constant to edit ([76be5e0](https://github.com/LuigiDavideMicca/borgo/commit/76be5e0e94778a17bf9195ba80d616dfdfdf7783))
* **dev:** a file the build only read is not a file that changed ([45953a8](https://github.com/LuigiDavideMicca/borgo/commit/45953a849db8f30ac6b1c4722aef74e41f06b265))
* **dev:** a save made while its side is rebuilding replaces that rebuild, it does not queue behind it ([2dca53e](https://github.com/LuigiDavideMicca/borgo/commit/2dca53e5dd254652b7db07bbb0bf562f3762e7aa))
* **docs:** the link to what /_image answers names the id the heading has ([13d5174](https://github.com/LuigiDavideMicca/borgo/commit/13d5174c0708755addf7991b91092cdd2833a041))
* **example:** a post names the languages it is written in, not a translation that is a 404 ([c85c7f5](https://github.com/LuigiDavideMicca/borgo/commit/c85c7f5b2c410f6a3dfcf1d5ad034f8b1a72f5a3))
* **example:** the example passes borgo check --browser --strict, and an e2e project holds it there ([94daea4](https://github.com/LuigiDavideMicca/borgo/commit/94daea40ee93839f8202b2e30281d1d14159a9a8))
* href.ts and view-transition.ts are browser modules a client entry may reach ([55b3fcf](https://github.com/LuigiDavideMicca/borgo/commit/55b3fcff13d1c535dd20676d268b4e782a5451de))
* **images:** &lt;Image&gt; refuses the store keys /_image refuses ([9876718](https://github.com/LuigiDavideMicca/borgo/commit/987671876a938a194f0ab5022303a466ee8c29b8))
* llms.txt escapes every markdown character of its text, and a link's content cannot start a section of llms-full.txt ([10de835](https://github.com/LuigiDavideMicca/borgo/commit/10de8353e64615d5e1340e4d3de5ee3454f942ee))
* **migrate:** an applied history with two files of one number is read, and BEGIN ATOMIC is a body ([fb874da](https://github.com/LuigiDavideMicca/borgo/commit/fb874dacbad35dbb0f4d1070c643b336b43d0923))
* one site's refused purge no longer keeps the purge from the other sites ([a4ef7ad](https://github.com/LuigiDavideMicca/borgo/commit/a4ef7ada3066ae4834bb49a61549e646379939e4))
* POST /_theme is never moved, and the build's trailing slash is the front's word ([cf66b4f](https://github.com/LuigiDavideMicca/borgo/commit/cf66b4f9a7017d00fe697d4efda07ed650d4893c))
* **storage:** a Disk deletes like a bucket, and names the one thing it cannot hold ([33f4eb5](https://github.com/LuigiDavideMicca/borgo/commit/33f4eb5187b3aa8088ea1826b11cc1f61f8df699))
* **storage:** a key of a Disk is its exact spelling, on a disk that folds case too ([a9cb433](https://github.com/LuigiDavideMicca/borgo/commit/a9cb43364a50894cb216f386b8c607a2cf34ac91))
* the front reads the route table early for a trailing slash alone ([68dea6f](https://github.com/LuigiDavideMicca/borgo/commit/68dea6ffd84c43c6d56feccf0ba78e78aeb6b370))
* the internal listener believes a stated language only when it is one of i18n.ts's ([dd71df1](https://github.com/LuigiDavideMicca/borgo/commit/dd71df17448972bd9083f60ba78419dd7088a7a1))
* the middleware judges a picture of public/ by the file's address, whatever the Matcher names ([0dbd935](https://github.com/LuigiDavideMicca/borgo/commit/0dbd935dfaf410eb611612be629df3bc6704dc17))
* the request id stays on every response, a stored one included ([cf203ad](https://github.com/LuigiDavideMicca/borgo/commit/cf203adc1ae166ddc9e6bb7a0cc70873bb214e74))
* the site template publishes its port on loopback, installs from its lockfile, and its proxy logs no client-claimed address ([09250b1](https://github.com/LuigiDavideMicca/borgo/commit/09250b123e8a0cd9a18734a8422757013c7c29ac))
* the tag reader follows the tokenizer into its corners, and gives up where it cannot ([eccdab8](https://github.com/LuigiDavideMicca/borgo/commit/eccdab869a5fa669ea21ba014e0e1bb715807aed))
* the theme form sends a visitor back to a path of the site as it reads once normalised ([019c149](https://github.com/LuigiDavideMicca/borgo/commit/019c1494c385f8fe9ba22f6f07f1164c736328b7))
* under borgo dev a name no site answers goes to the default site from the first table ([82512d0](https://github.com/LuigiDavideMicca/borgo/commit/82512d06fd979af32107f8e0de3b42163ce26aac))
* under localePrefix "never" every page answer says its language and varies on Accept-Language and the cookie ([eded5ee](https://github.com/LuigiDavideMicca/borgo/commit/eded5eee8a4b89c8d9784bb04c265024f710b367))
* view transitions are opt-in, asked for with viewTransition = true ([2d996fb](https://github.com/LuigiDavideMicca/borgo/commit/2d996fb1e98c4bec19d83ac7ca06ab06d67d70be))
* what reaches the cdn is what the app drops, and only the build's files answer another origin ([638dac0](https://github.com/LuigiDavideMicca/borgo/commit/638dac0b1b2ed61dabf958627d78eb47dc3e813d))
* with a purge listener of its own, the public port answers the purge path 404 before anything reads its key ([abeed83](https://github.com/LuigiDavideMicca/borgo/commit/abeed834d380747bbb3ea9f4f618eb3fc003088c))


### Performance Improvements

* a document names the chunks its page needs in modulepreload links ([08e5a69](https://github.com/LuigiDavideMicca/borgo/commit/08e5a69c2fc57781a877682c6cadf4658f90e6a5))
* a document with nothing pending leaves as one body, gzipped by Bun.gzipSync ([74d1fb2](https://github.com/LuigiDavideMicca/borgo/commit/74d1fb224f3d7bf468d23cf55c9fd68480da44a4))
* an event stream ends from its request and the latch, without a goroutine of its own ([f06c292](https://github.com/LuigiDavideMicca/borgo/commit/f06c2927cd7a288d2cf74ae5e0d93f20c8058dd3))
* the front makes no language memo for an app whose addresses carry their language ([6f5d88f](https://github.com/LuigiDavideMicca/borgo/commit/6f5d88fa3c3941c2d4fca779d9b53188eadf5b33))
* the rest of public/ is served from memory, and a held file is not stat'ed on every Windows request ([8ea8f32](https://github.com/LuigiDavideMicca/borgo/commit/8ea8f321131fb71e4b4c21e128e411113fc5af25))

## [1.3.0](https://github.com/LuigiDavideMicca/borgo/compare/v1.2.0...v1.3.0) (2026-12-08)


### Features

* a contact form in the example app, its letters sent from the jobs queue ([5500282](https://github.com/LuigiDavideMicca/borgo/commit/55002829b30df42a17ad10629d516f284984e872))
* a layout's card is the default of the pages under it ([41cee3e](https://github.com/LuigiDavideMicca/borgo/commit/41cee3e12a3e44be3cee2d9c3615f897c3442595))
* a page the client runtime shows is logged as a view ([874e4a6](https://github.com/LuigiDavideMicca/borgo/commit/874e4a6284f8cad62b14cb278ebe243ee2c55bc4))
* a page's card, drawn from JSX and named by og:image in its head ([882247d](https://github.com/LuigiDavideMicca/borgo/commit/882247dc2ee69012b6ff59813b8e4d3fdff140d3))
* a prefetch is logged as a prefetch, not as a navigation ([b17408d](https://github.com/LuigiDavideMicca/borgo/commit/b17408dc9cb32fe090b20fecfaa9755fc9833ac7))
* a reader for MaxMind DB country files ([c54de1a](https://github.com/LuigiDavideMicca/borgo/commit/c54de1a37568be50b023e5f93863f0c5a1d494dc))
* a site in several languages, each page at a translated address under pages/[lang]/ ([53bfe45](https://github.com/LuigiDavideMicca/borgo/commit/53bfe45c6bd4ec8e107780705838283cced5507b))
* borgo dev restarts the render service when a font file changes ([e6a9f3d](https://github.com/LuigiDavideMicca/borgo/commit/e6a9f3dd338f822ff3229cf3b268e26d6d8f8bee))
* borgo doctor names a missing sharp or card renderer ([419a3a8](https://github.com/LuigiDavideMicca/borgo/commit/419a3a806271521ff45bb79c7538d90949405af3))
* borgo doctor names a react below the floor ([38dc5b1](https://github.com/LuigiDavideMicca/borgo/commit/38dc5b1d058daf1831b5c97cffe9d694d99e25c5))
* borgo export writes sitemap.xml, robots.txt and the feeds ([01b023c](https://github.com/LuigiDavideMicca/borgo/commit/01b023cfacf889f7375719fddda8f99a50fa419a))
* borgo export writes the card of every page it writes ([9f6c741](https://github.com/LuigiDavideMicca/borgo/commit/9f6c7419e55dca8d06232491e67e73c245014d6c))
* borgo export writes the redirect table as _redirects ([452823e](https://github.com/LuigiDavideMicca/borgo/commit/452823eacb82bf828b4f5d4f94feb4d2862c8982))
* borgo font downloads a font into the app and declares it ([dfd8408](https://github.com/LuigiDavideMicca/borgo/commit/dfd84088b8ad70a1c60523e3ae981e32a90da5ef))
* BORGO_NOINDEX, and the staging copy it is for ([46f3e94](https://github.com/LuigiDavideMicca/borgo/commit/46f3e9492fdd3d007a02061c722a5fa7cd7ebd0c))
* borgo.Country, the visitor's country from a trusted proxy or a GeoIP file ([9aa8c72](https://github.com/LuigiDavideMicca/borgo/commit/9aa8c721d6149484f26f87c25f56a950a7f40909))
* catch-all routes, [...slug] for one segment or more and [[...slug]] for any number ([8685617](https://github.com/LuigiDavideMicca/borgo/commit/868561780f70473196ea71bac868664d014cf7cf))
* country in the contexts of middleware.ts, loaders and actions ([01f2123](https://github.com/LuigiDavideMicca/borgo/commit/01f2123e22a4c084bcf583febc2bb3c778e5eaaa))
* every document links the fonts of fonts.ts ([a16d130](https://github.com/LuigiDavideMicca/borgo/commit/a16d130866177ec0cc51910f910ee45f7ae165de))
* font metrics read from a ttf, otf, woff or woff2 file ([af01af0](https://github.com/LuigiDavideMicca/borgo/commit/af01af07b00af2696e1b29ebe4996b3b64c7ce69))
* fonts.ts, the font files a build serves under their hash ([31c8a78](https://github.com/LuigiDavideMicca/borgo/commit/31c8a78b8e04cd6562d51bbec5921ef3d67dc494))
* images of images/ made into avif, webp and their own kind at build, and &lt;Image&gt; to show them ([fd25dba](https://github.com/LuigiDavideMicca/borgo/commit/fd25dba07361054a23b775ee132289e16cfb0e2a))
* images.ts sets the widths and the qualities images/ is made with ([958b793](https://github.com/LuigiDavideMicca/borgo/commit/958b793d446a50ca7d6fc4d1ab94aac0212f89ec))
* messages per language, useT() over next-intl's files, and borgo i18n check ([de2b59c](https://github.com/LuigiDavideMicca/borgo/commit/de2b59cf0d262563b5fb770ed166a5b3b5fb536e))
* package jobs, background work kept in postgres, retried with backoff, stopped with the server ([a1905bc](https://github.com/LuigiDavideMicca/borgo/commit/a1905bce3c7ee39c4035748e6194b878535db81a))
* redirects.ts, a redirect table checked at build against the pages ([f32bc7f](https://github.com/LuigiDavideMicca/borgo/commit/f32bc7fca37aa73d76d33eb284ede45e6f8a7de4))
* sitemap.ts, robots.ts and feeds.ts, answered by the render service ([7081728](https://github.com/LuigiDavideMicca/borgo/commit/70817287c47c4c29e256b6790e17c8b8541d9d4e))
* the access log says what kind of request each line is ([b9f22a0](https://github.com/LuigiDavideMicca/borgo/commit/b9f22a03ad15fda46838a75ed8e9c30774d5cd7d))
* the access log writes a path as the routes name it, never a token in it ([5275b87](https://github.com/LuigiDavideMicca/borgo/commit/5275b874abf64ab6e80c14db561e071b7ee4b532))
* the go front answers the redirect table before the cache and the render ([84eb316](https://github.com/LuigiDavideMicca/borgo/commit/84eb3169333cdecc3e8cf5ab6594c0ad5c05e202))
* the scripts of index.html carry the nonce of the response ([a5bf8d3](https://github.com/LuigiDavideMicca/borgo/commit/a5bf8d30de66eeddfea121b943d66feb12aca9a7))
* useHydrated(), for a time the server and the browser would render apart ([8782176](https://github.com/LuigiDavideMicca/borgo/commit/8782176c6db4586bae7e5f4e961c3a322a4bf882))


### Bug Fixes

* /assets is reserved for redirects and feeds, and a page at /api is named dead ([549b482](https://github.com/LuigiDavideMicca/borgo/commit/549b48273f4d1c1b39b735386c1f48cac54db744))
* a cached image is reused only as the image it was made from ([0a743ce](https://github.com/LuigiDavideMicca/borgo/commit/0a743ce6b903db02dc7bcfe557c7ce4973e5e16a))
* a card is drawn in a worker, stopped past 8 s, its text held to 2,000 ([f91d627](https://github.com/LuigiDavideMicca/borgo/commit/f91d627f2c02adf819b97b5a80e0b5d742707467))
* a card that failed is not drawn again for a minute ([372b151](https://github.com/LuigiDavideMicca/borgo/commit/372b151a0852cee283631b8444c8c9d5bac62f55))
* a card's loader is asked at the origin, not at the Host of the request ([e0c3a3c](https://github.com/LuigiDavideMicca/borgo/commit/e0c3a3cdaaf599955eba665d516c5ca7e156dd47))
* a card's stop is timed from its draw, not from a fresh worker's load ([bfcd2b6](https://github.com/LuigiDavideMicca/borgo/commit/bfcd2b64fac3f0fd9bef256fe72ddbb8d30c1bb8))
* a catch-all page's chunk is named without the dots that hide it ([1f77e54](https://github.com/LuigiDavideMicca/borgo/commit/1f77e54c5fc5e925bcc2b376ae27953f0b24e885))
* a client navigation's query names are dropped however they are encoded ([53f7acf](https://github.com/LuigiDavideMicca/borgo/commit/53f7acf0dc27949c8f25596cc9a0dbae21d7ad71))
* a country header that already means something else is refused ([d330e62](https://github.com/LuigiDavideMicca/borgo/commit/d330e626cae2a3220569a10eda1c1d52a7e6ef3b))
* a database file's cost is bounded by its size, and its label is read by words ([56e684f](https://github.com/LuigiDavideMicca/borgo/commit/56e684fadcfd7b69379a12ad4a7c7da92757278f))
* a database of another kind is refused, at boot and at a reload ([313c53e](https://github.com/LuigiDavideMicca/borgo/commit/313c53e814b3c87486108361b7d021edaff104f9))
* a date in a sitemap or a feed is a day of the calendar ([4bd1700](https://github.com/LuigiDavideMicca/borgo/commit/4bd1700aaad1c9ffecffc3b9c2cf4c6c615f9ef7))
* a date is a Date, a day or an ISO time with its zone ([2fd86cd](https://github.com/LuigiDavideMicca/borgo/commit/2fd86cda9dd6d4c8f25a9512786bf90a5d953e23))
* a file of public/ is served before a catch-all page ([aae7a58](https://github.com/LuigiDavideMicca/borgo/commit/aae7a58f6b03b6264479338425072cf24a4a5ea1))
* a font file is published only when every byte of it is the font's ([3e689ec](https://github.com/LuigiDavideMicca/borgo/commit/3e689ec4f93db577aaaa7d9ffcbf7900a769cd67))
* a font path that names a windows device is refused ([bb46ff9](https://github.com/LuigiDavideMicca/borgo/commit/bb46ff923a6e19ac87552e6ea7b01531c25f183f))
* a font path Windows would read as another name is refused ([e7a8e4d](https://github.com/LuigiDavideMicca/borgo/commit/e7a8e4d7aa14089a90dc02cb7c59a0415a795b4c))
* a font weight is digits, and a unicode range is unicode and in order ([cc491bd](https://github.com/LuigiDavideMicca/borgo/commit/cc491bd98c030475effbee8f5ce89e37ad58bb87))
* a font's compressed streams end where they say, and it has no private block ([242ba4e](https://github.com/LuigiDavideMicca/borgo/commit/242ba4e133ab48a1a752b6ead52c0e8de13ccdac))
* a form that answers with another page in place sends its view ([0e001f8](https://github.com/LuigiDavideMicca/borgo/commit/0e001f8e983b778011088f305dd8f746f2aa3295))
* a job queue that stops mid-claim, fails with a NUL, or is stopped twice loses nothing ([6550aa2](https://github.com/LuigiDavideMicca/borgo/commit/6550aa2ed07ec840adb10ea36c067384c41ebfdb))
* a line separator in the name, and a message counted as the browser counts it ([336658c](https://github.com/LuigiDavideMicca/borgo/commit/336658cc450ddfeadc5f7a7322c9b65b15ef2da0))
* a lookup walks a bounded number of values, however they nest ([e865da0](https://github.com/LuigiDavideMicca/borgo/commit/e865da0c607ea4e8d70a0cc3e753528962572985))
* a message is measured before its surrounding whitespace is cut ([7989470](https://github.com/LuigiDavideMicca/borgo/commit/79894709f65541a3664a7866efa4bab67e8e8bf2))
* a page at /metrics is told it is the metrics endpoint, whatever BORGO_METRICS says ([b01eb85](https://github.com/LuigiDavideMicca/borgo/commit/b01eb8524c01c8d2abcb1fa7245d99e156983709))
* a page shown at an address middleware.ts rewrites is counted ([29e5088](https://github.com/LuigiDavideMicca/borgo/commit/29e5088122a25512f5bf803eb3573d7c11c44f40))
* a redirect that sends its own addresses back to itself fails the build ([1b40fd4](https://github.com/LuigiDavideMicca/borgo/commit/1b40fd4e9aa4585c2391bc1e64f09f36e0a4b2b0))
* a redirect whose to has a dot segment is refused, at build and at the front ([018c004](https://github.com/LuigiDavideMicca/borgo/commit/018c004f722f1b4393552dc9eef61036ee38a0d1))
* a root file of 1.3 spelled in another case is named, as style.scss is ([ca289e5](https://github.com/LuigiDavideMicca/borgo/commit/ca289e553d04560217f8750a0a1404aaed1d0c2e))
* a shared render warns about the country only when a loader reads it ([2e03180](https://github.com/LuigiDavideMicca/borgo/commit/2e031802baab6e36e6e0ecae7b5fea8e824e8be7))
* a unicode range is read part by part, as the browser reads it ([4885a16](https://github.com/LuigiDavideMicca/borgo/commit/4885a16cc0c7a885e0819c823b37ca7f016c6b33))
* a woff's tables are bounded in total, and a table named twice is refused ([1066854](https://github.com/LuigiDavideMicca/borgo/commit/1066854629f50430f40aecf445bd50ecf7a9e8a6))
* an image file is trusted by the hash in its name, not by its length ([f350bde](https://github.com/LuigiDavideMicca/borgo/commit/f350bdecc867607b3d92c1aa09c806ea5245a5fa))
* an image keeps the proportions of the box it reserved when its file lands ([bdced84](https://github.com/LuigiDavideMicca/borgo/commit/bdced840dfc3dde70b0988a9257986f5057c8892))
* an images/ the app keeps without sharp warns instead of stopping the build ([b9e6973](https://github.com/LuigiDavideMicca/borgo/commit/b9e697377317616e45131713ca8f98adb274e09b))
* an optional catch-all in the middle of a sitemap or feed pattern is refused, as in a redirect ([27fd7ce](https://github.com/LuigiDavideMicca/borgo/commit/27fd7ceb9da02b9f6b782b5be43cfe5bc6cb9cfa))
* borgo export points at the page that says what _redirects is ([3983000](https://github.com/LuigiDavideMicca/borgo/commit/39830003b1aa0ba1c7d43b378eb6175a84263cc2))
* borgo export says which matcher entry kept a page or the 404 out, and what a static host does instead ([92c4623](https://github.com/LuigiDavideMicca/borgo/commit/92c4623017e91b675820404cd09858feef7120df))
* borgo font checks a cut in fonts.ts against what the parser makes of it ([4721832](https://github.com/LuigiDavideMicca/borgo/commit/4721832201143d2f97f326f13c43fc2b7a0e6014))
* borgo font checks fonts.ts as the build reads it, and writes all or nothing ([38794bb](https://github.com/LuigiDavideMicca/borgo/commit/38794bb103cece0f902c1902741dee187bc47c22))
* borgo font edits only a fonts.ts made of font declarations ([1c4fa7c](https://github.com/LuigiDavideMicca/borgo/commit/1c4fa7c37ce05e881cb12b34aa48ba1e9e15e60f))
* borgo font keeps code written without semicolons, and a remove is all or nothing ([58603b0](https://github.com/LuigiDavideMicca/borgo/commit/58603b008027508352c5fbf50e22e4c4423a57af))
* borgo font looks for a use of the name in the code as the parser prints it ([9446dbc](https://github.com/LuigiDavideMicca/borgo/commit/9446dbcc1c5d23143521e9891cfa5b0a5d94c9ca))
* borgo font reads fonts.ts in pieces that must print the whole file ([08bed97](https://github.com/LuigiDavideMicca/borgo/commit/08bed97c9ae63e9af37ffcc45f449eb30e5b52be))
* borgo font refuses a cut it cannot prove, and keeps to the app's own folders ([3f9c574](https://github.com/LuigiDavideMicca/borgo/commit/3f9c57483fa63b6104bb796d0aae306618c2c7af))
* borgo.Limit lets go of an address once its window is over ([a132145](https://github.com/LuigiDavideMicca/borgo/commit/a1321454813bb5859b4cb80ced45fb9956ccc11a))
* country settings that say nothing are refused, and CheckEnv reads the file ([01daeff](https://github.com/LuigiDavideMicca/borgo/commit/01daeff4749aee9e7d54d034a4b977735bae5cf4))
* **dev:** a refused boot says the app is not running, and .env is watched ([385d206](https://github.com/LuigiDavideMicca/borgo/commit/385d206d991aecde88756604f4f4a0124f77522c))
* fonts.ts may print, and a font file is read at the size it was checked ([2568d72](https://github.com/LuigiDavideMicca/borgo/commit/2568d726b9b766cd890fef0c34150026ce657cf5))
* i18n.ts's origin is refused as the sitemap and the feeds refuse one ([266217e](https://github.com/LuigiDavideMicca/borgo/commit/266217eae4c7c948d00a81ed65f435b265120e82))
* metadata that multiplies is refused, not decoded ([e1dc291](https://github.com/LuigiDavideMicca/borgo/commit/e1dc29131da8082c04a3c74f647b1ce81a0529e0))
* only the last segment of a pattern is a catch-all, in the render service as in the front ([8a8506c](https://github.com/LuigiDavideMicca/borgo/commit/8a8506c1078b9ffe033bb5fdb5f80df23d60928f))
* redirects.ts and i18n.ts may print, as fonts.ts may ([ee519e6](https://github.com/LuigiDavideMicca/borgo/commit/ee519e63bb4fdf7cc86817faeaef788806e43098))
* the bun floor moves to 1.4.5, the release the render service is proven on ([b943a84](https://github.com/LuigiDavideMicca/borgo/commit/b943a84da1f15cdaa84572b33cc7c23fde825b31))
* the country's header name never reaches the browser ([e9a3563](https://github.com/LuigiDavideMicca/borgo/commit/e9a35633b15dbffa5b4aa4ebeda009100218efc2))
* the example image carries what its dependencies need at run time ([378448c](https://github.com/LuigiDavideMicca/borgo/commit/378448cb95551ab9772c013287e37407a5e2eaea))
* the front caches the sitemap and the feeds under their own policy ([d1f8e2d](https://github.com/LuigiDavideMicca/borgo/commit/d1f8e2d41c2c775db0e5efc619a5c1e7ccce2a94))
* the front keeps one copy of a card for every host ([b89ffa4](https://github.com/LuigiDavideMicca/borgo/commit/b89ffa41dde773bfac89c6e29d7dc0d77f7a26f6))
* the go floor moves to 1.27.4, the patch that closes the server's holes ([571d30a](https://github.com/LuigiDavideMicca/borgo/commit/571d30aa2944422431c7fc8441c5fc477ced3f2c))
* the react floor moves to 19.3, the renderer borgo's ssr is verified on ([7b49bd7](https://github.com/LuigiDavideMicca/borgo/commit/7b49bd7232fb4ec6272bff84c2368c37b21ffe5d))
* the security headers survive an early hint the front passes on ([fe18ccb](https://github.com/LuigiDavideMicca/borgo/commit/fe18ccbbd116dfacef559b2209f14ab0e4fe097d))
* the sitemap's own addresses come first in the policy table ([4fe3183](https://github.com/LuigiDavideMicca/borgo/commit/4fe31839da739ae79b794e7c612c4e84454c05be))
* what fonts.ts prints after its declarations, or a fonts.ts that never ends ([fd4203c](https://github.com/LuigiDavideMicca/borgo/commit/fd4203c554463e492c41ab9dd0e1f9d23281df5d))
* what the verifier found in BORGO_NOINDEX ([83facc5](https://github.com/LuigiDavideMicca/borgo/commit/83facc51ff812418e79bcec0c2adb4368af44247))
* what the verifier found in the contact form ([bffc16b](https://github.com/LuigiDavideMicca/borgo/commit/bffc16b67b48ba9585b918d0e73c880db98124b9))


### Performance Improvements

* a cached page with a nonce is replayed through a pooled gzip writer ([47f5e34](https://github.com/LuigiDavideMicca/borgo/commit/47f5e34c5943c9f487902a09f19bae5bd15190a9))
* a compressed props or action answer is deflated by Bun.gzipSync ([f0d7b51](https://github.com/LuigiDavideMicca/borgo/commit/f0d7b51c49210149014739604aa51d507e8e85e1))
* a loader's call to the go api asks for no content coding ([629e620](https://github.com/LuigiDavideMicca/borgo/commit/629e620f399495f9f4983f85b0c78e447bc97d67))
* a websocket's writer hands the kernel a burst in one write ([dc6342d](https://github.com/LuigiDavideMicca/borgo/commit/dc6342d20a18845e0ecd2c4fb18b4a51e408ff2a))
* borgo.JSON encodes into a pooled buffer ([0f9cfd7](https://github.com/LuigiDavideMicca/borgo/commit/0f9cfd7a23af2e30f5ca85288028e0c0895f2aaf))
* the front's memory goes to code before images ([7494f77](https://github.com/LuigiDavideMicca/borgo/commit/7494f77df11cef861b8f35a4e29a21d18f1f4319))
* the proxy copies a page through a pooled buffer ([c3299b9](https://github.com/LuigiDavideMicca/borgo/commit/c3299b9fa07f6904b29b888dd6976b4586064a96))
* the public port copies a request once, and reads header lists in place ([18b9033](https://github.com/LuigiDavideMicca/borgo/commit/18b9033e8193dbddff60187d7adc9f0aef31f085))
* the render service builds no asset index at boot ([a829154](https://github.com/LuigiDavideMicca/borgo/commit/a829154e31d72f23dea8db32132f5e74cb7441fb))
* the route table is compiled once and read once per page request ([6ac2ad7](https://github.com/LuigiDavideMicca/borgo/commit/6ac2ad7e2516327c53f55455f57642b8e60cb60e))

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

package borgo

import (
	"bytes"
	"encoding/json"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Static assets on the go front: public/, served with the policy the bun
// front server has always applied (compress.ts), ported line for line so
// /assets stops paying the process hop. Measured before it was built
// (bench/results/spikes): a 31 kB file answered from disk on every request
// queued badly on windows at 64 connections (7k req/s, p99 170 ms); the same
// file from memory answered 26.8k. So what the build vouched for - the
// hashed outputs the inventory names, a bounded set - is read once at boot
// and served from memory. Since 1.4 the rest of public/ is too, file by file
// up to a megabyte and after the build's outputs, under the same budget: a
// favicon, robots.txt, a font or a json file the build did not write was
// opened per request, and a live stat still decides, per request, whether
// the bytes held are the file's (send).
//
// The rules that cost the most to learn are kept with their reasons:
// `immutable` for a year needs three facts at once and none of them is a
// name's shape; a dotfile is not public content; the etag is weak because the
// pair it is built from can be preserved across a byte-for-byte substitution;
// the sibling actually sent is the one vouched for, not the identity beside
// it.

const (
	publicDir = "public"
	// what the build writes for the root of the site, looked at before
	// public/: the stamped copy of public/sw.js, the manifest of pwa.ts
	builtPublicDir = ".borgo/public"
	inventoryFile  = ".borgo/build-output.json"
	immutable      = "public, max-age=31536000, immutable"
)

// what the boot reads into memory, in total: the hashed outputs of a build
// are a few megabytes; an app that puts a video in public/assets with a
// hashed name is served from disk past this. A variable only so a test can
// hold the budget to a few bytes instead of writing 64 MiB of fixtures - the
// check had no test at all before (found by the verifier of phase 1)
var memoryBudget int64 = 64 << 20

// the largest file of public/ the build did not write that is held in
// memory: past it a file is opened per request, so a video dropped into
// public/ is not read in at boot
var unvouchedFileCap int64 = 1 << 20

// how long a stat that found a held file unchanged is taken as still true.
// On Windows a stat costs tens of microseconds (GetFileAttributesEx, and
// whatever filter the antivirus puts in front of it) and was most of the
// time of a file served from memory; elsewhere it is about a microsecond
// and is taken on every request, as before. A file replaced or deleted on
// disk is seen at most this late, which is the same as a request that
// arrived this much earlier: the bytes, the length, the ETag and the
// Last-Modified sent are always those of the copy held, never a mix.
var statWindow = defaultStatWindow()

func defaultStatWindow() time.Duration {
	if runtime.GOOS == "windows" {
		return 100 * time.Millisecond
	}
	return 0
}

// when the bytes held were last found to be the file's, in nanoseconds
// since statClock; zero for never
type heldCheck struct{ at atomic.Int64 }

var statClock = time.Now()

// types worth compressing; images, fonts and media are already compressed
var compressibleExt = map[string]bool{
	".js": true, ".mjs": true, ".css": true, ".html": true, ".htm": true, ".svg": true,
	".json": true, ".map": true, ".txt": true, ".md": true, ".xml": true, ".webmanifest": true,
}

func isCompressiblePath(p string) bool {
	return compressibleExt[strings.ToLower(path.Ext(p))]
}

// a file whose own name starts with a dot is not public content: .DS_Store,
// .swp, a dropped .env all answered 200 once. Last segment only, never a
// directory: .well-known/ (rfc 8615) must stay served.
func isHiddenAsset(p string) bool {
	return strings.HasPrefix(path.Base(p), ".")
}

// the other half, judged against the url: a hidden directory anywhere in
// the path, except .well-known as the FIRST segment, exact and not folded -
// the rfc's paths are case-sensitive and every acme client writes it lower-case.
func inHiddenDirectory(urlPath string) bool {
	// nearly every path has no segment that starts with a dot
	if !strings.Contains(urlPath, "/.") {
		return false
	}
	segments := strings.Split(urlPath, "/")
	for i := 1; i < len(segments)-1; i++ {
		s := segments[i]
		if strings.HasPrefix(s, ".") && !(i == 1 && s == ".well-known") {
			return true
		}
	}
	return false
}

// own table first: mime.TypeByExtension reads the windows registry, where a
// box with a broken .js association answers text/plain and every script is
// then refused under nosniff. The fallback covers what the table does not.
var assetTypes = map[string]string{
	".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
	".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json", ".xml": "application/xml; charset=utf-8",
	".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
	".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".avif": "image/avif", ".ico": "image/x-icon", ".wasm": "application/wasm",
	".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
	".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".pdf": "application/pdf",
}

func assetType(p string) string {
	ext := strings.ToLower(path.Ext(p))
	if t, ok := assetTypes[ext]; ok {
		return t
	}
	if t := mime.TypeByExtension(ext); t != "" {
		return t
	}
	return "application/octet-stream"
}

// buildOutputs is what a build recorded: where it wrote, and the byte length
// of each output whose name carries its content hash - a list, not a
// pattern, and a length, not a bare name, because `immutable` is a claim
// about bytes (readBuildOutputs in build.ts).
type buildOutputs struct {
	dir   string
	sizes map[string]int64
	// one per borgo build, for buildIDFromInventory
	build string
}

func readBuildOutputs(file string) buildOutputs {
	none := buildOutputs{}
	raw, err := os.ReadFile(file)
	if err != nil {
		return none
	}
	var parsed struct {
		Dir    string                     `json:"dir"`
		Hashed map[string]json.RawMessage `json:"hashed"`
		Build  string                     `json:"build"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return none
	}
	none.build = parsed.Build
	if parsed.Dir == "" || parsed.Hashed == nil {
		return none
	}
	sizes := map[string]int64{}
	for name, v := range parsed.Hashed {
		if name == "" || strings.ContainsAny(name, `/\`) {
			continue
		}
		var size int64
		// a recorded 0 would pin any truncated file at that name
		if json.Unmarshal(v, &size) != nil || size <= 0 {
			continue
		}
		sizes[name] = size
	}
	if len(sizes) == 0 {
		return none
	}
	return buildOutputs{dir: strings.TrimRight(filepath.ToSlash(parsed.Dir), "/"), sizes: sizes, build: parsed.Build}
}

// recordedSize is the byte length the build recorded for this exact path.
// The directory is compared whole, not by segment name: gating on `assets/`
// pinned /copy/assets/... for a year on bytes the bundler never saw. A
// service worker is never pinned: it controls every url in its scope.
func (o buildOutputs) recordedSize(p string) (int64, bool) {
	if o.dir == "" {
		return 0, false
	}
	u := filepath.ToSlash(p)
	if u == "public/sw.js" || strings.HasSuffix(u, "/public/sw.js") {
		return 0, false
	}
	if !strings.HasPrefix(u, o.dir+"/") {
		return 0, false
	}
	name := u[len(o.dir)+1:]
	if name == "" || strings.Contains(name, "/") {
		return 0, false
	}
	size, ok := o.sizes[name]
	return size, ok
}

// the one place a year is granted, and against the disk twice: the manifest
// vouches for a name, and whatever occupies it would inherit the year. Two
// lengths: the representation sent (a replaced .gz pinned 75 stale bytes
// where 749 were vouched for) and the identity behind it (a partial deploy
// must not keep pinning a leftover sibling).
func pinPolicy(sent, identity pinned) string {
	if sent.vouched() && identity.vouched() {
		return immutable
	}
	return "no-cache"
}

type pinned struct {
	recorded int64
	ok       bool
	onDisk   int64
}

func (p pinned) vouched() bool { return p.ok && p.recorded == p.onDisk }

// size and mtime, base36; the suffix keeps one url's encodings from
// revalidating each other. Weak because the pair is: equal lengths share the
// size half and cp -p, rsync -t, tar and docker COPY carry the mtime across.
// W/ disqualifies the tag from If-Range, where a wrong match splices bytes.
func assetEtag(size int64, mtime time.Time, suffix string) string {
	return `W/"` + strconv.FormatInt(size, 36) + "-" + strconv.FormatInt(mtime.UnixMilli(), 36) + suffix + `"`
}

// pickEncoding is the first server-preferred encoding the client accepts
// with q > 0; the parameter name folds case (rfc 9110 §5.6.6). The header is
// walked where it stands, once per encoding offered, which is one or two: read
// into a map it was most of what a file from memory allocated.
func pickEncoding(acceptEncoding string, preferred []string) string {
	if acceptEncoding == "" {
		return ""
	}
	for _, enc := range preferred {
		quality, named := codingQuality(acceptEncoding, enc)
		if !named {
			quality, _ = codingQuality(acceptEncoding, "*")
		}
		if quality > 0 {
			return enc
		}
	}
	return ""
}

// codingQuality is the q of the last entry that names the coding, and whether
// one does; a q that is no number is a refusal
func codingQuality(acceptEncoding, coding string) (quality float64, named bool) {
	for part := range strings.SplitSeq(acceptEncoding, ",") {
		token, params, _ := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(token), coding) {
			continue
		}
		quality, named = 1, true
		for param := range strings.SplitSeq(params, ";") {
			key, value, _ := strings.Cut(param, "=")
			if !strings.EqualFold(strings.TrimSpace(key), "q") {
				continue
			}
			f, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
			if err != nil {
				f = 0
			}
			quality = f
		}
	}
	return quality, named
}

type assetVariant struct {
	path     string // on disk
	encoding string // "" for the identity, else "br" or "gzip"
	recorded int64
	pinnedOK bool
	// the bytes, when the build vouched for them and the budget allowed;
	// nil means the file is opened per request
	data []byte
	// the mtime those bytes had when they were read. Length alone vouched
	// for the memory copy, so a same-length in-place replacement kept being
	// served from the boot bytes while the ETag - size and mtime, read live -
	// advertised the new file: clients revalidated, got a new tag, and still
	// received the old body (found by the verifier of phase 1)
	mtime time.Time
	// shared by every copy of the variant: statWindow
	held *heldCheck
	// the mode the bytes were read under: a file whose permissions changed
	// keeps its mtime (chmod moves only the ctime), and the copy held would
	// go on answering for a file the server may no longer read
	mode fs.FileMode
	// the tag of the bytes held, which their length and mtime make
	etag string
}

// keep holds bytes read from the disk, with what the stat beside them said
func (v *assetVariant) keep(data []byte, st os.FileInfo) {
	v.data, v.mtime, v.mode, v.held = data, st.ModTime(), st.Mode(), &heldCheck{}
	v.etag = v.tag(st)
}

func (v *assetVariant) tag(st os.FileInfo) string {
	suffix := ""
	if v.encoding != "" {
		suffix = "-" + v.encoding
	}
	return assetEtag(st.Size(), st.ModTime(), suffix)
}

type assetInfo struct {
	identity     assetVariant
	variants     []assetVariant // server preference order: br, gzip
	encodings    []string       // theirs, in the same order
	compressible bool
	contentType  string
}

type assetIndex struct {
	root  string
	byURL map[string]*assetInfo
	folds bool
	// served under the name a file has on disk and no other, though the disk
	// folds case: set where api/middleware.go guards the app, whose Matcher
	// names addresses in one spelling - /PRIVATE/report.txt was the file a
	// Matcher of "/private/*" guards, served past it
	exact   bool
	outputs buildOutputs
	// builtPublicDir's files, served in place of public/'s of the same name;
	// nil in production when the build wrote none
	built *assetIndex
	// dev rebuilds under stable names: nothing is indexed and no sibling is
	// offered, every request is a live look at the disk
	dev bool
	// BORGO_ASSET_ORIGIN is set: /assets is fetched from another origin -
	// in cors mode, a module script and a font - and answers it
	crossOrigin bool
}

// allowCrossOrigin: a file of the build is the same bytes for whoever asks,
// and holds nothing a page of another origin could not fetch anyway, so it
// answers any origin, without credentials. Only under /assets, the build's
// own directory, and only the kinds a page loads from there in cors mode or
// shows: a script, a stylesheet, a font, an image. Not a source map, not
// precache.json, not whatever else lands in the directory
func (ix *assetIndex) allowCrossOrigin(h http.Header, r *http.Request) {
	if ix.crossOrigin && strings.HasPrefix(r.URL.Path, "/assets/") && crossOriginAsset[strings.ToLower(path.Ext(r.URL.Path))] {
		h.Set("Access-Control-Allow-Origin", "*")
	}
}

var crossOriginAsset = map[string]bool{
	".js": true, ".mjs": true, ".css": true,
	".woff2": true, ".woff": true, ".ttf": true, ".otf": true,
	".avif": true, ".webp": true, ".jpg": true, ".jpeg": true, ".png": true, ".gif": true, ".svg": true,
}

// newAssetIndex walks root once. Production only in substance: in dev the
// index is empty and every request is answered live.
func newAssetIndex(root string, outputs buildOutputs, dev bool) *assetIndex {
	ix := &assetIndex{root: root, byURL: map[string]*assetInfo{}, outputs: outputs, dev: dev}
	if dev {
		return ix
	}
	type stat struct {
		size  int64
		mtime time.Time
	}
	files := map[string]stat{}
	var names []string
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		u := filepath.ToSlash(p)
		rel := strings.TrimPrefix(u, filepath.ToSlash(root))
		if d.IsDir() {
			// hidden ancestors are never entered: the index must not carry
			// what no request can reach
			if p != root && inHiddenDirectory(rel+"/x") {
				return fs.SkipDir
			}
			return nil
		}
		if isHiddenAsset(u) {
			return nil
		}
		// a symlink present at boot is judged as a file found after it is:
		// by the name the disk resolves, under the root, not hidden. The live
		// branch refuses a link to outside public/, and the two must agree
		// (found by the verifier of this step). The stat recorded is the
		// target's: a link's own is a few bytes of path
		var info fs.FileInfo
		if d.Type()&fs.ModeSymlink != 0 {
			if !ix.linkStaysInside(p) {
				return nil
			}
			info, err = os.Stat(p)
		} else {
			info, err = d.Info()
		}
		if err != nil || info.IsDir() {
			return nil
		}
		files[u] = stat{size: info.Size(), mtime: info.ModTime()}
		names = append(names, u)
		return nil
	})
	ix.folds = foldsCase(names, runtime.GOOS == "windows" || runtime.GOOS == "darwin")

	var budget int64 = memoryBudget
	load := func(v *assetVariant) {
		data, err := os.ReadFile(v.path)
		if err != nil || int64(len(data)) != v.recorded {
			return
		}
		st, err := os.Stat(v.path)
		if err != nil || st.Size() != v.recorded {
			return
		}
		v.keep(data, st)
	}
	// a file the build did not write: its length is the walk's, and the
	// stat before the read and the one after must agree, so a file being
	// written at boot is left on disk rather than held half-written
	loadUnvouched := func(v *assetVariant) {
		walked := files[v.path]
		before, err := os.Stat(v.path)
		if err != nil || before.Size() != walked.size {
			return
		}
		data, err := os.ReadFile(v.path)
		if err != nil || int64(len(data)) != walked.size {
			return
		}
		after, err := os.Stat(v.path)
		if err != nil || after.Size() != walked.size || !after.ModTime().Equal(before.ModTime()) {
			return
		}
		v.keep(data, after)
	}
	// what is read is decided first, in order and by the lengths the walk
	// found, and read after, several at a time: the budget is spent the same
	// way on every boot, and a build of a few hundred files is not opened one
	// by one before the port answers
	read := func(all []*assetVariant, wanted func(*assetVariant) (int64, bool), load func(*assetVariant)) {
		var chosen []*assetVariant
		for _, v := range all {
			if size, ok := wanted(v); ok && size <= budget {
				budget -= size
				chosen = append(chosen, v)
			}
		}
		atOnce(len(chosen), func(n int) { load(chosen[n]) })
	}
	base := filepath.ToSlash(root)
	// images wait for everything else: a gallery's photographs filling the
	// budget sent the chunks every page needs to disk
	var first, images []*assetVariant
	// in the walk's order, not map order: the budget is first come first
	// served, and ranging over the map meant WHICH outputs were held in
	// memory changed between two boots of the same build - two identical
	// hosts measuring different p99s for no reason either could see (noted by
	// the verifier of phase 1). WalkDir visits in lexical order, so names is
	// already sorted; a sort here was tried and changed nothing, which the
	// mutation that deleted it proved
	for _, u := range names {
		if strings.HasSuffix(u, ".br") || strings.HasSuffix(u, ".gz") {
			// a sibling is reached through its identity, never indexed on its own
			continue
		}
		info := &assetInfo{compressible: isCompressiblePath(u), contentType: assetType(u)}
		info.identity = assetVariant{path: u}
		info.identity.recorded, info.identity.pinnedOK = outputs.recordedSize(u)
		if info.compressible {
			for _, enc := range [][2]string{{"br", ".br"}, {"gzip", ".gz"}} {
				if _, ok := files[u+enc[1]]; !ok {
					continue
				}
				v := assetVariant{path: u + enc[1], encoding: enc[0]}
				v.recorded, v.pinnedOK = outputs.recordedSize(u + enc[1])
				info.variants = append(info.variants, v)
				info.encodings = append(info.encodings, v.encoding)
			}
		}
		queue := &first
		if strings.HasPrefix(info.contentType, "image/") {
			queue = &images
		}
		*queue = append(*queue, &info.identity)
		for i := range info.variants {
			*queue = append(*queue, &info.variants[i])
		}
		url := strings.TrimPrefix(u, base)
		ix.byURL[url] = info
		// the folded alias the lookup falls back to, never over a real url
		if ix.folds {
			if folded := strings.ToLower(url); folded != url {
				if _, taken := ix.byURL[folded]; !taken {
					ix.byURL[folded] = info
				}
			}
		}
	}
	all := append(first, images...)
	read(all, func(v *assetVariant) (int64, bool) {
		return v.recorded, v.pinnedOK && files[v.path].size == v.recorded
	}, load)
	// after every output of the build, in the same order: what the build
	// vouched for is never sent to disk by a file it did not write
	read(all, func(v *assetVariant) (int64, bool) {
		size := files[v.path].size
		return size, !v.pinnedOK && size > 0 && size <= unvouchedFileCap
	}, loadUnvouched)
	return ix
}

// atOnce calls do for 0 to n-1, a few at a time, and returns when all have:
// for what a boot reads, where most of the time is spent opening files
func atOnce(n int, do func(int)) {
	var next atomic.Int64
	var wg sync.WaitGroup
	for range min(n, 8) {
		wg.Go(func() {
			for {
				at := int(next.Add(1)) - 1
				if at >= n {
					return
				}
				do(at)
			}
		})
	}
	wg.Wait()
}

// foldsCase is measured on the names just read, not guessed from the
// platform: two spellings that fold together are proof of a case-sensitive
// disk; otherwise one name is flipped and stat'ed. Doubt resolves toward
// not folding - "case-sensitive" on a folding disk only loses the indexed
// path (the live look still answers), "case-insensitive" on one that does
// not fold serves another file's bytes.
func foldsCase(names []string, fallback bool) bool {
	seen := map[string]bool{}
	probe := ""
	for _, n := range names {
		folded := strings.ToLower(n)
		if seen[folded] {
			return false
		}
		seen[folded] = true
		if probe == "" {
			if flipped := flipASCII(path.Base(n)); flipped != "" {
				probe = path.Dir(n) + "/" + flipped
			}
		}
	}
	if probe == "" {
		return fallback
	}
	_, err := os.Stat(filepath.FromSlash(probe))
	return err == nil
}

// ascii only: ß uppercases to two characters and a dotless ı is not the fold
// any filesystem applies
func flipASCII(name string) string {
	moved := false
	out := []rune(name)
	for i, r := range out {
		switch {
		case r >= 'a' && r <= 'z':
			out[i] = r - 'a' + 'A'
			moved = true
		case r >= 'A' && r <= 'Z':
			out[i] = r - 'A' + 'a'
			moved = true
		}
	}
	if !moved {
		return ""
	}
	return string(out)
}

// linkStaysInside is liveFile's containment and hidden rule for a symlink
// the walk met: the canonical target must lie under the resolved root and
// carry no hidden segment under its real name.
func (ix *assetIndex) linkStaysInside(p string) bool {
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return false
	}
	root, err := filepath.EvalSymlinks(ix.root)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(root, real)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	relURL := "/" + filepath.ToSlash(rel)
	return !isHiddenAsset(relURL) && !inHiddenDirectory(relURL)
}

// has is whether tryServe would find a file for the path. Production reads
// the index only: a file added to public/ after boot does not beat a catch-all.
func (ix *assetIndex) has(p string) bool {
	if ix.built != nil && ix.built.has(p) {
		return true
	}
	if ix.dev {
		_, _, ok := ix.liveFile(p)
		return ok
	}
	return ix.lookup(p) != nil
}

// serves is whether tryServe answers a GET of the path: the index, or the
// disk for a file put in public/ since the boot. /_image asks it, so that a
// picture the front serves as itself is one it shows resized
func (ix *assetIndex) serves(p string) bool {
	if !ix.dev && sourceMap(p) {
		return false
	}
	if p == "/" || strings.Contains(p, "..") || strings.ContainsAny(p, "\\\x00") || inHiddenDirectory(p) {
		return false
	}
	if runtime.GOOS == "windows" && strings.ContainsAny(p, windowsReserved) {
		return false
	}
	if ix.lookup(p) != nil {
		return true
	}
	if isHiddenAsset(p) {
		return false
	}
	_, _, ok := ix.liveFile(p)
	return ok
}

func (ix *assetIndex) lookup(url string) *assetInfo {
	if info := ix.byURL[url]; info != nil || !ix.folds || ix.exact {
		return info
	}
	return ix.byURL[strings.ToLower(url)]
}

// windows aliases a file under names the path checks never saw: an ntfs
// alternate stream (file.css::$DATA) and the reserved characters
var windowsReserved = `:*?"<>|`

// tryServe answers a request for a file under public/ and reports whether it
// did. GET and HEAD only: a public/ file must not shadow a post. The path is
// the decoded one, so traversal is checked on what would be opened. An
// extension-less path reaches here only when no route owns it
// (front.routeOwns), so the disk is never probed on a page request - that
// probe once cost 4.6% of the ssr profile.
// sourceMap: a file a bundler wrote beside a script or a stylesheet, which
// holds their source. The build keeps its own out of public/assets; one left
// there by an older build, a copy by hand or a vendored library is not
// served in production either. A file that merely ends in .map is a file.
func sourceMap(p string) bool {
	lower := strings.ToLower(p)
	return strings.HasSuffix(lower, ".js.map") || strings.HasSuffix(lower, ".mjs.map") || strings.HasSuffix(lower, ".css.map")
}

func (ix *assetIndex) tryServe(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	p := r.URL.Path
	if !ix.dev && sourceMap(p) {
		return false
	}
	if p == "/" || strings.Contains(p, "..") || strings.ContainsAny(p, "\\\x00") || inHiddenDirectory(p) {
		return false
	}
	if runtime.GOOS == "windows" && strings.ContainsAny(p, windowsReserved) {
		return false
	}
	// has, not the look at the disk a miss ends in: in production the index
	// of the few files the build wrote is a map lookup
	if ix.built != nil && ix.built.has(p) && ix.built.tryServe(w, r) {
		return true
	}
	if info := ix.lookup(p); info != nil {
		ix.serveIndexed(w, r, info)
		return true
	}
	if isHiddenAsset(p) {
		return false
	}

	file, st, ok := ix.liveFile(p)
	if !ok {
		return false
	}
	ix.serveLive(w, r, file, st)
	return true
}

// liveFile resolves a url to the file the disk actually has under root, and
// judges the guards on THAT name. The spelling asked is what the checks
// above saw; the disk may answer it with another file: on windows an 8.3
// short name (ENV~1.LOC) resolves to .env.local and never starts with a dot,
// a trailing dot or space is dropped, and a symlink inside public/ may point
// outside it (found by the verifier of this step). EvalSymlinks returns the
// canonical long path; anything not under root, hidden under its real name,
// or spelled differently from what was asked (case aside, where the disk
// folds) is not served.
func (ix *assetIndex) liveFile(p string) (string, os.FileInfo, bool) {
	asked := filepath.Join(ix.root, filepath.FromSlash(p))
	real, err := filepath.EvalSymlinks(asked)
	if err != nil {
		return "", nil, false
	}
	root, err := filepath.EvalSymlinks(ix.root)
	if err != nil {
		return "", nil, false
	}
	rel, err := filepath.Rel(root, real)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", nil, false
	}
	relURL := "/" + filepath.ToSlash(rel)
	if isHiddenAsset(relURL) || inHiddenDirectory(relURL) {
		return "", nil, false
	}
	if relURL != p && !(ix.folds && !ix.exact && strings.EqualFold(relURL, p)) {
		return "", nil, false
	}
	// windows answers EvalSymlinks in the disk's own spelling, a mac in the
	// one asked: /PRIVATE/report.txt came back as itself and passed the
	// check above. Where one name is the rule, each segment is looked up
	// among the names its directory holds
	if ix.folds && ix.exact && !spelledAsOnDisk(root, rel) {
		return "", nil, false
	}
	// a file, and no device: windows has a NUL in every folder
	st, err := os.Stat(real)
	if err != nil || !st.Mode().IsRegular() {
		return "", nil, false
	}
	return real, st, true
}

// spelledAsOnDisk reports whether every segment of rel, a path under root,
// is spelled as its directory holds it, byte for byte: on a disk that folds
// case or unicode normalization, a name that opens a file is not always its
// name.
func spelledAsOnDisk(root, rel string) bool {
	dir := root
	for _, segment := range strings.Split(rel, string(filepath.Separator)) {
		f, err := os.Open(dir)
		if err != nil {
			return false
		}
		names, err := f.Readdirnames(-1)
		f.Close()
		if err != nil || !slices.Contains(names, segment) {
			return false
		}
		dir = filepath.Join(dir, segment)
	}
	return true
}

// statHeld is statLive for a variant whose bytes are held: inside
// statWindow of a stat that found the file unchanged, the bytes held are
// taken to be the file's without asking the disk. A stat that finds the file
// changed or gone is never remembered, so from then on every request looks.
func statHeld(v *assetVariant) (os.FileInfo, bool) {
	if v.data == nil || v.held == nil {
		return statLive(v.path)
	}
	window := statWindow
	if window > 0 {
		if at := v.held.at.Load(); at != 0 && time.Since(statClock)-time.Duration(at) < window {
			return heldInfo{v}, true
		}
	}
	st, ok := statLive(v.path)
	if ok && v.holds(st) {
		if window > 0 {
			v.held.at.Store(int64(time.Since(statClock)))
		}
	} else {
		v.held.at.Store(0)
	}
	return st, ok
}

// holds is whether the bytes held are still the file a stat just found: the
// same length, modification time and mode as when they were read
func (v *assetVariant) holds(st os.FileInfo) bool {
	return v.data != nil && int64(len(v.data)) == st.Size() && v.mtime.Equal(st.ModTime()) && v.mode == st.Mode()
}

// what a stat inside the window answers: the copy held, as it was when it
// was last found on disk
type heldInfo struct{ v *assetVariant }

func (h heldInfo) Name() string       { return path.Base(h.v.path) }
func (h heldInfo) Size() int64        { return int64(len(h.v.data)) }
func (h heldInfo) Mode() fs.FileMode  { return h.v.mode }
func (h heldInfo) ModTime() time.Time { return h.v.mtime }
func (h heldInfo) IsDir() bool        { return false }
func (h heldInfo) Sys() any           { return nil }

func statLive(p string) (os.FileInfo, bool) {
	st, err := os.Stat(filepath.FromSlash(p))
	if err != nil || st.IsDir() {
		return nil, false
	}
	return st, true
}

// serveIndexed: the variant chosen from the snapshot, everything sent from a
// live stat. The index was taken at boot and the disk moved on (a deploy
// swapping files in place): one stat settles a gone sibling (degrade to
// identity), a gone identity (404), and the length the pin is judged on.
func (ix *assetIndex) serveIndexed(w http.ResponseWriter, r *http.Request, info *assetInfo) {
	variant := &info.identity
	if len(info.variants) > 0 {
		// negotiate against the encodings this asset has: offering br for
		// a file with only a .gz makes "br, gzip" resolve to br, miss, and
		// ship identity past the sibling
		if enc := pickEncoding(r.Header.Get("Accept-Encoding"), info.encodings); enc != "" {
			variant = &info.variants[slices.Index(info.encodings, enc)]
		}
	}
	identityLive, ok := statHeld(&info.identity)
	if !ok {
		// a sibling whose identity file is gone is refused too: serving it
		// made one url answer 200 or 404 by Accept-Encoding alone
		http.NotFound(w, r)
		return
	}
	live := identityLive
	if variant.encoding != "" {
		if sibling, ok := statHeld(variant); ok {
			live = sibling
		} else {
			variant = &info.identity
		}
	}
	h := w.Header()
	// one allocation for the values of all five: canonical names, each value
	// a slice of its own that an append copies
	values := make([]string, 0, 5)
	set := func(name, value string) {
		values = append(values, value)
		n := len(values)
		h[name] = values[n-1 : n : n]
	}
	set("Cache-Control", pinPolicy(
		pinned{variant.recorded, variant.pinnedOK, live.Size()},
		pinned{info.identity.recorded, info.identity.pinnedOK, identityLive.Size()},
	))
	if info.compressible {
		set("Vary", "Accept-Encoding")
	}
	ix.allowCrossOrigin(h, r)
	set("Content-Type", info.contentType)
	if variant.encoding != "" {
		set("Content-Encoding", variant.encoding)
	}
	if variant.holds(live) {
		set("Etag", variant.etag)
	} else {
		set("Etag", variant.tag(live))
	}
	ix.send(w, r, variant, live)
}

// the codings a file written beside another may have, in the order preferred
var siblingEncodings = []string{"br", "gzip"}

// serveLive is the path for what the index never saw - dev, and anything
// written into public/ after boot: the same negotiation off the disk.
func (ix *assetIndex) serveLive(w http.ResponseWriter, r *http.Request, file string, st os.FileInfo) {
	sent := file
	live := st
	suffix := ""
	h := w.Header()
	compressible := isCompressiblePath(file)
	encoding := ""
	if compressible {
		h.Set("Vary", "Accept-Encoding")
		if !ix.dev {
			encoding = pickEncoding(r.Header.Get("Accept-Encoding"), siblingEncodings)
		}
	}
	if encoding != "" {
		ext := ".gz"
		if encoding == "br" {
			ext = ".br"
		}
		if sibling, ok := statLive(file + ext); ok {
			sent, live, suffix = file+ext, sibling, "-"+encoding
			h.Set("Content-Encoding", encoding)
		} else {
			encoding = ""
		}
	}
	sentRecorded, sentOK := ix.outputs.recordedSize(sent)
	idRecorded, idOK := ix.outputs.recordedSize(file)
	h.Set("Cache-Control", pinPolicy(pinned{sentRecorded, sentOK, live.Size()}, pinned{idRecorded, idOK, st.Size()}))
	h.Set("Content-Type", assetType(file))
	ix.allowCrossOrigin(h, r)
	h.Set("ETag", assetEtag(live.Size(), live.ModTime(), suffix))
	ix.send(w, r, &assetVariant{path: filepath.ToSlash(sent), encoding: encoding}, live)
}

// send hands the body to http.ServeContent, which owns the conditionals
// with the rules bun applied by hand: If-None-Match compares weakly, so a
// client echoing our W/"..." gets its 304; If-Range compares strongly, so a
// weak tag never authorises a range and the whole representation goes
// rather than new bytes spliced onto an old prefix; a bare Range is a 206.
//
// An If-Range that carries a date is taken out with its Range before
// ServeContent sees it: it would honour one equal to Last-Modified, and a
// date is no stronger than our tag - two encodings of one file written in
// the same second share it, and a resume that arrived without the first
// request's Accept-Encoding would be filled from the other one's bytes.
//
// The body goes down in pieces of at most 32 KiB, the write deadline moving
// before each. Held in memory, or with a length to state, through a pooled
// buffer and every wrapper's Write: io.Copy with no ReadFrom to find
// allocated a buffer the size of the file, up to 32 KiB, per response. A file
// read from the disk goes by the ReadFrom the front's writers have since 2.0
// (hijack.go), which is the kernel's copy where the connection has one.
func (ix *assetIndex) send(w http.ResponseWriter, r *http.Request, variant *assetVariant, live os.FileInfo) {
	name := path.Base(variant.path)
	size := int64(-1)
	if variant.encoding != "" {
		size = live.Size()
	}
	if _, ok := w.(io.ReaderFrom); !ok || size >= 0 {
		w = &pooledCopy{w, size}
	}
	if r.Header.Get("If-Range") != "" {
		r = r.Clone(r.Context())
		r.Header.Del("If-Range")
		r.Header.Del("Range")
	}
	if variant.holds(live) {
		http.ServeContent(w, r, name, live.ModTime(), bytes.NewReader(variant.data))
		return
	}
	// from the disk, the name is judged again as it resolves now: a symlink
	// indexed at boot may since point outside public/, or at a hidden file,
	// and the walk's verdict on it was about its old target
	if !ix.linkStaysInside(filepath.FromSlash(variant.path)) {
		notFoundAfterAll(w, r)
		return
	}
	f, err := os.Open(filepath.FromSlash(variant.path))
	if err != nil {
		notFoundAfterAll(w, r)
		return
	}
	defer f.Close()
	http.ServeContent(w, r, name, live.ModTime(), f)
}

// useBuilt puts the build's own files for the root in front of public/'s
func (ix *assetIndex) useBuilt(built *assetIndex) {
	if built.dev || len(built.byURL) > 0 {
		ix.built = built
	}
}

// notFoundAfterAll is a 404 for a file whose headers were already set: what
// they say is about bytes that are not sent, and http.Error takes off the
// length alone - a cache kept the 404, labelled with the file's coding, for
// as long as the file was pinned
func notFoundAfterAll(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	for _, name := range []string{"Cache-Control", "Content-Encoding", "ETag", "Access-Control-Allow-Origin"} {
		h.Del(name)
	}
	http.NotFound(w, r)
}

// newAssetIndexLogged is what serveFront calls: the walk, and one line
// saying what was taken into memory.
func newAssetIndexLogged(outputs buildOutputs, dev bool) *assetIndex {
	ix := newAssetIndex(publicDir, outputs, dev)
	ix.useBuilt(newAssetIndex(builtPublicDir, buildOutputs{}, dev))
	if dev {
		return ix
	}
	var vouched, others, files int
	var bytesHeld int64
	seen := map[*assetInfo]bool{}
	for _, info := range ix.byURL {
		if seen[info] {
			continue
		}
		seen[info] = true
		files++
		for _, v := range append([]assetVariant{info.identity}, info.variants...) {
			if v.data == nil {
				continue
			}
			if v.pinnedOK {
				vouched++
			} else {
				others++
			}
			bytesHeld += int64(len(v.data))
		}
	}
	log.Printf("borgo: %d files under %s indexed, held in memory: %d vouched by the build, %d others (%d KiB)", files, publicDir, vouched, others, bytesHeld>>10)
	return ix
}

// pooledCopy gives a writer that has no ReadFrom one that copies through
// the proxy's pooled buffers and the writer's own Write.
//
// size is the length of a compressed sibling, -1 for anything else:
// http.ServeContent leaves the length out of a whole answer that has a
// coding, for the sake of handlers that compress on the way out. A file on
// disk has one, and without it a HEAD does not say it and a GET goes chunked.
type pooledCopy struct {
	http.ResponseWriter
	size int64
}

func (p *pooledCopy) WriteHeader(code int) {
	if h := p.Header(); code == http.StatusOK && p.size >= 0 && h.Get("Content-Length") == "" {
		h.Set("Content-Length", strconv.FormatInt(p.size, 10))
	}
	p.ResponseWriter.WriteHeader(code)
}

func (p *pooledCopy) ReadFrom(src io.Reader) (int64, error) {
	buf := proxyCopyBuffers.Get()
	defer proxyCopyBuffers.Put(buf)
	// writerOnly: CopyBuffer would otherwise find this ReadFrom again
	return io.CopyBuffer(writerOnly{p.ResponseWriter}, src, buf)
}

type writerOnly struct{ io.Writer }

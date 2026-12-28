package storage

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// S3 keeps the files in a bucket of a service that speaks Amazon S3's
// protocol: AWS itself, MinIO, Garage, Ceph, Cloudflare R2, Backblaze B2 and
// the object storage most hosts sell. The five requests a Store makes - put,
// head, get with a range, delete, and a look at the bucket - are written
// here and signed with AWS Signature Version 4, rather than brought in with
// a client library and everything it depends on.
//
// The bucket stays private. Objects are written with no ACL, and read by this
// server, which streams them to whoever the app let through, or by whoever
// holds an address SignedURL made. Make one with NewS3, which checks the
// settings; the zero value is not usable.
type S3 struct {
	endpoint  *url.URL
	bucket    string
	region    string
	prefix    string
	accessKey string
	secretKey string
	pathStyle bool
	client    *http.Client
	spoolDir  string
	// the clock requests are signed with; a test sets it
	now func() time.Time
}

// S3Config is what NewS3 needs to reach a bucket.
type S3Config struct {
	// Endpoint is the service's address with its scheme and nothing after the
	// host: https://s3.eu-central-1.amazonaws.com, http://127.0.0.1:9000.
	// Without the bucket.
	Endpoint string
	// Bucket is the bucket's name: 3 to 63 lower-case letters, digits, dots
	// and dashes.
	Bucket string
	// Region signs the requests; "" is us-east-1, which MinIO and most
	// services that are not AWS accept whatever they are.
	Region string
	// Prefix is written before every key: "app/" keeps the app's files in a
	// folder of a bucket that holds other things. Letters, digits, dots,
	// dashes, underscores and slashes.
	Prefix string
	// AccessKeyID and SecretAccessKey are the keys the requests are signed
	// with. The secret never leaves this process: not in a request, not in an
	// error, not in a log line.
	AccessKeyID     string
	SecretAccessKey string
	// PathStyle puts the bucket in the path (endpoint/bucket/key), as MinIO
	// and most services that are not AWS want, rather than in the host name
	// (bucket.endpoint/key).
	PathStyle bool
	// Client sends the requests; nil is a client of borgo's own, with a
	// deadline on everything but the body and no redirect followed.
	Client *http.Client
	// SpoolDir holds the file a Put of unknown size is counted into before it
	// is sent, since a bucket wants the length first; "" is os.TempDir().
	SpoolDir string
}

var (
	bucketRe = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	prefixRe = regexp.MustCompile(`^[A-Za-z0-9._/-]{0,200}$`)
)

// NewS3 checks the settings and is the bucket they name. Each thing wrong is
// said, and nothing is sent: Check asks the bucket itself.
func NewS3(c S3Config) (*S3, error) {
	var missing []string
	for _, f := range []struct{ name, value string }{
		{"Endpoint", c.Endpoint}, {"Bucket", c.Bucket},
		{"AccessKeyID", c.AccessKeyID}, {"SecretAccessKey", c.SecretAccessKey},
	} {
		if strings.TrimSpace(f.value) == "" {
			missing = append(missing, f.name)
		}
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("storage: an S3 store needs %s", strings.Join(missing, ", "))
	}
	endpoint, err := url.Parse(strings.TrimRight(strings.TrimSpace(c.Endpoint), "/"))
	if err != nil || (endpoint.Scheme != "https" && endpoint.Scheme != "http") || endpoint.Host == "" ||
		endpoint.User != nil || endpoint.Path != "" || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return nil, errors.New("storage: Endpoint is the service's address with its scheme and nothing after the host, https://s3.example.com, without the bucket")
	}
	// a scheme's own port is left out: a browser drops it from Host, and an
	// address signed for the host with it is refused there
	endpoint.Host = strings.TrimSuffix(endpoint.Host, map[string]string{"https": ":443", "http": ":80"}[endpoint.Scheme])
	bucket := strings.TrimSpace(c.Bucket)
	if !bucketRe.MatchString(bucket) || strings.Contains(bucket, "..") {
		return nil, fmt.Errorf("storage: Bucket %q is not a bucket name: 3 to 63 lower-case letters, digits, dots and dashes", bucket)
	}
	region := strings.TrimSpace(c.Region)
	if region == "" {
		region = "us-east-1"
	}
	prefix := strings.Trim(strings.TrimSpace(c.Prefix), "/")
	if !prefixRe.MatchString(prefix) || strings.Contains(prefix, "..") || strings.Contains(prefix, "//") {
		return nil, errors.New("storage: Prefix is letters, digits, dots, dashes, underscores and slashes, up to 200")
	}
	if prefix != "" {
		prefix += "/"
	}
	// the bucket in the host name needs a name that is one
	if !c.PathStyle && strings.Contains(bucket, ".") && endpoint.Scheme == "https" {
		return nil, errors.New("storage: a Bucket name with dots does not fit a certificate as part of the host: set PathStyle")
	}
	return &S3{
		endpoint: endpoint, bucket: bucket, region: region, prefix: prefix,
		accessKey: strings.TrimSpace(c.AccessKeyID), secretKey: c.SecretAccessKey, pathStyle: c.PathStyle,
		client: c.Client, spoolDir: c.SpoolDir,
	}, nil
}

var defaultClient = &http.Client{
	Transport: &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
	},
	// a bucket that redirects is misconfigured: the signature would not
	// hold at the other end anyway, and following it could carry a request
	// somewhere it was not meant to go
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (s *S3) httpClient() *http.Client {
	if s.client != nil {
		return s.client
	}
	return defaultClient
}

// Name is "the bucket <bucket> at <host>".
func (s *S3) Name() string {
	return "the bucket " + s.bucket + " at " + s.endpoint.Host
}

// objectURL is where key is, the bucket in the path or in the host
func (s *S3) objectURL(key string) *url.URL {
	u := *s.endpoint
	p := "/" + s.prefix + key
	if s.pathStyle {
		p = "/" + s.bucket + p
	} else {
		u.Host = s.bucket + "." + u.Host
	}
	u.Path = p
	u.RawPath = encodePath(p)
	u.RawQuery = ""
	return &u
}

func (s *S3) bucketURL() *url.URL {
	u := *s.endpoint
	if s.pathStyle {
		u.Path = "/" + s.bucket + "/"
	} else {
		u.Host = s.bucket + "." + u.Host
		u.Path = "/"
	}
	u.RawPath = encodePath(u.Path)
	return &u
}

const emptyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

// Put sends the file with its length and the hash of its bytes, both signed.
// A body that cannot be read twice, or whose size is not known, is first
// counted and hashed into a file of SpoolDir - bounded by opts.Max - and sent
// from there, so a large upload is never held in memory. One request: up to
// 5 GiB, the most a bucket takes in one.
func (s *S3) Put(ctx context.Context, key string, r io.Reader, size int64, opts PutOptions) (Info, error) {
	at, err := place(ctx, key)
	if err != nil {
		return Info{}, err
	}
	info, err := s.put(ctx, at, r, size, opts)
	return named(info, key), err
}

func (s *S3) put(ctx context.Context, key string, r io.Reader, size int64, opts PutOptions) (Info, error) {
	if !ValidKey(key) {
		return Info{}, invalid(key)
	}
	if err := tooLarge(size, opts.Max); err != nil {
		return Info{}, err
	}
	body, n, sum, cleanup, err := s.prepare(ctx, r, size, opts.Max)
	if err != nil {
		return Info{}, err
	}
	defer cleanup()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, s.objectURL(key).String(), io.NopCloser(io.LimitReader(body, n)))
	if err != nil {
		return Info{}, err
	}
	req.ContentLength = n
	if n == 0 {
		req.Body = http.NoBody
	} else if at, ok := body.(io.ReaderAt); ok {
		// the bytes from their start again, for the request to be sent a
		// second time (do). Read by offset, so that the first sending, which
		// may not have let go of the file yet, moves nothing under it
		if start, err := body.Seek(0, io.SeekCurrent); err == nil {
			again := func() (io.ReadCloser, error) { return io.NopCloser(io.NewSectionReader(at, start, n)), nil }
			req.Body, _ = again()
			req.GetBody = again
		}
	}
	kind := opts.ContentType
	if kind == "" {
		kind = "application/octet-stream"
	}
	req.Header.Set("Content-Type", kind)
	res, err := s.do(req, sum)
	if err != nil {
		return Info{}, err
	}
	defer drain(res)
	if res.StatusCode != http.StatusOK {
		return Info{}, s.failure("put", key, res)
	}
	etag := res.Header.Get("ETag")
	if etag == "" {
		etag = `"` + sum[:32] + `"`
	}
	return Info{Key: key, Size: n, ModTime: s.clock().UTC().Truncate(time.Second), ContentType: kind, ETag: etag}, nil
}

// prepare is the body to send from its start, its length and its hash. A
// seekable body of known size is read twice, once for the hash; anything
// else is spooled to a file once
func (s *S3) prepare(ctx context.Context, r io.Reader, size, max int64) (io.ReadSeeker, int64, string, func(), error) {
	if rs, ok := r.(io.ReadSeeker); ok && size >= 0 {
		start, err := rs.Seek(0, io.SeekCurrent)
		if err == nil {
			sum := sha256.New()
			n, err := copyBounded(ctx, sum, rs, size, max)
			if err != nil {
				return nil, 0, "", nil, err
			}
			if _, err := rs.Seek(start, io.SeekStart); err != nil {
				return nil, 0, "", nil, err
			}
			return rs, n, hex.EncodeToString(sum.Sum(nil)), func() {}, nil
		}
	}
	dir := s.spoolDir
	if dir == "" {
		dir = os.TempDir()
	}
	spool, err := os.CreateTemp(dir, "borgo-s3-*")
	if err != nil {
		return nil, 0, "", nil, fmt.Errorf("storage: cannot spool an upload in %s: %w", dir, err)
	}
	cleanup := func() {
		spool.Close()
		os.Remove(spool.Name())
	}
	sum := sha256.New()
	n, err := copyBounded(ctx, io.MultiWriter(spool, sum), r, size, max)
	if err == nil {
		_, err = spool.Seek(0, io.SeekStart)
	}
	if err != nil {
		cleanup()
		return nil, 0, "", nil, err
	}
	return spool, n, hex.EncodeToString(sum.Sum(nil)), cleanup, nil
}

func (s *S3) Stat(ctx context.Context, key string) (Info, error) {
	at, err := place(ctx, key)
	if err != nil {
		return Info{}, err
	}
	info, err := s.stat(ctx, at)
	return named(info, key), err
}

func (s *S3) stat(ctx context.Context, key string) (Info, error) {
	if !ValidKey(key) {
		return Info{}, invalid(key)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, s.objectURL(key).String(), nil)
	if err != nil {
		return Info{}, err
	}
	res, err := s.do(req, emptyHash)
	if err != nil {
		return Info{}, err
	}
	drain(res)
	if res.StatusCode == http.StatusNotFound {
		return Info{}, ErrNotFound
	}
	if res.StatusCode != http.StatusOK {
		return Info{}, s.failure("head", key, res)
	}
	size, err := strconv.ParseInt(res.Header.Get("Content-Length"), 10, 64)
	if err != nil || size < 0 {
		return Info{}, fmt.Errorf("storage: head %s: no length in the answer", key)
	}
	mod, _ := http.ParseTime(res.Header.Get("Last-Modified"))
	etag := res.Header.Get("ETag")
	if etag == "" {
		etag = `"` + strconv.FormatInt(size, 16) + "-" + strconv.FormatInt(mod.Unix(), 16) + `"`
	}
	kind := res.Header.Get("Content-Type")
	if kind == "" {
		kind = "application/octet-stream"
	}
	return Info{Key: key, Size: size, ModTime: mod, ContentType: kind, ETag: etag}, nil
}

func (s *S3) Open(ctx context.Context, key string) (Object, error) {
	at, err := place(ctx, key)
	if err != nil {
		return nil, err
	}
	info, err := s.stat(ctx, at)
	if err != nil {
		return nil, err
	}
	return &s3Object{s: s, ctx: ctx, at: at, info: named(info, key)}, nil
}

func (s *S3) Delete(ctx context.Context, key string) error {
	key, err := place(ctx, key)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, s.objectURL(key).String(), nil)
	if err != nil {
		return err
	}
	res, err := s.do(req, emptyHash)
	if err != nil {
		return err
	}
	defer drain(res)
	// S3 answers 204 for a key that was never there too
	if res.StatusCode != http.StatusNoContent && res.StatusCode != http.StatusOK && res.StatusCode != http.StatusNotFound {
		return s.failure("delete", key, res)
	}
	return nil
}

// Check asks the bucket whether it is there and these keys may use it: at
// boot, so that a wrong setting is in the log at once and not at the first
// upload.
func (s *S3) Check(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, s.bucketURL().String(), nil)
	if err != nil {
		return err
	}
	res, err := s.do(req, emptyHash)
	if err != nil {
		return err
	}
	drain(res)
	switch res.StatusCode {
	case http.StatusOK:
		return nil
	case http.StatusNotFound:
		return fmt.Errorf("storage: the bucket %s does not exist at %s", s.bucket, s.endpoint.Host)
	case http.StatusForbidden, http.StatusUnauthorized:
		return fmt.Errorf("storage: the bucket %s at %s refused these keys (%d)", s.bucket, s.endpoint.Host, res.StatusCode)
	default:
		return fmt.Errorf("storage: the bucket %s at %s answered %d", s.bucket, s.endpoint.Host, res.StatusCode)
	}
}

// Public says whether the bucket lists what it holds to somebody who signs
// nothing. A bucket an app's private files are in must not: say so at boot.
func (s *S3) Public(ctx context.Context) bool {
	u := s.bucketURL()
	u.RawQuery = "list-type=2&max-keys=1"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return false
	}
	res, err := s.httpClient().Do(req)
	if err != nil {
		return false
	}
	drain(res)
	return res.StatusCode == http.StatusOK
}

// SignedURL is a presigned GET of the file (AWS Signature Version 4 in the
// query string), valid for ttl, at most MaxSignedTTL. Nothing is sent to the
// bucket to make it, so a key with no file gets an address that answers 404.
func (s *S3) SignedURL(ctx context.Context, key string, ttl time.Duration, opts SignOptions) (string, error) {
	key, err := place(ctx, key)
	if err != nil {
		return "", err
	}
	if ttl < time.Second || ttl > MaxSignedTTL {
		return "", fmt.Errorf("storage: a signed address lives from 1 second to %s, not %s", MaxSignedTTL, ttl)
	}
	if strings.ContainsAny(opts.ContentType+opts.Disposition, "\r\n") {
		return "", errors.New("storage: SignOptions carries a line break")
	}
	u := s.objectURL(key)
	now := s.clock().UTC()
	stamp := now.Format("20060102T150405Z")
	scope := stamp[:8] + "/" + s.region + "/s3/aws4_request"
	q := url.Values{}
	q.Set("X-Amz-Algorithm", "AWS4-HMAC-SHA256")
	q.Set("X-Amz-Credential", s.accessKey+"/"+scope)
	q.Set("X-Amz-Date", stamp)
	q.Set("X-Amz-Expires", strconv.Itoa(int(ttl/time.Second)))
	q.Set("X-Amz-SignedHeaders", "host")
	if opts.ContentType != "" {
		q.Set("response-content-type", opts.ContentType)
	}
	if opts.Disposition != "" {
		q.Set("response-content-disposition", opts.Disposition)
	}
	canonical := strings.Join([]string{
		http.MethodGet,
		encodePath(u.Path),
		canonicalQuery(q),
		"host:" + u.Host + "\n",
		"host",
		"UNSIGNED-PAYLOAD",
	}, "\n")
	q.Set("X-Amz-Signature", s.signature(canonical, stamp, scope))
	u.RawQuery = canonicalQuery(q)
	return u.String(), nil
}

func (s *S3) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// do signs and sends
func (s *S3) do(req *http.Request, payloadHash string) (*http.Response, error) {
	s.sign(req, payloadHash, s.clock())
	// a bucket closes a connection it finds idle whenever it likes, and a
	// request on its way at that moment fails with nothing answered. Every
	// request here does the same thing done twice, so the client may send it
	// again on a new connection: said with a header net/http reads and, with
	// no value, does not send
	req.Header["Idempotency-Key"] = nil
	// the bytes as they are kept: a file with a Content-Encoding, unpacked on
	// the way, is not the Size the bucket says
	req.Header.Set("Accept-Encoding", "identity")
	res, err := s.send(req)
	if err != nil {
		// the url is the endpoint and a key: nothing secret, but the error is
		// said with the host alone
		var ue *url.Error
		if errors.As(err, &ue) {
			return nil, fmt.Errorf("storage: %s %s: %w", strings.ToLower(req.Method), req.URL.Host, ue.Err)
		}
		return nil, err
	}
	return res, nil
}

// send is the client's Do, which sends a request again when the connection was
// closed before its answer and not when it was closed under the bytes of the
// body: then the write is what fails, and net/http gives that error back. Sent
// again here, while the connection was one kept from an earlier request: a
// bucket that closes a new one is refusing, not tidying up
func (s *S3) send(req *http.Request) (*http.Response, error) {
	for again := 0; ; again++ {
		var reused bool
		ctx := httptrace.WithClientTrace(req.Context(), &httptrace.ClientTrace{
			GotConn: func(c httptrace.GotConnInfo) { reused = c.Reused },
		})
		res, err := s.httpClient().Do(req.WithContext(ctx))
		if err == nil || !reused || again == 3 || req.GetBody == nil || req.Context().Err() != nil || !cutOff(err) {
			return res, err
		}
		body, bodyErr := req.GetBody()
		if bodyErr != nil {
			return res, err
		}
		req.Body = body
	}
}

// cutOff: the connection failed as it was written to, and not for want of time
func cutOff(err error) bool {
	var op *net.OpError
	var late net.Error
	if errors.As(err, &late) && late.Timeout() {
		return false
	}
	return errors.As(err, &op) && (op.Op == "write" || op.Op == "readfrom")
}

var codeRe = regexp.MustCompile(`<Code>([A-Za-z0-9.]{1,64})</Code>`)

// failure is what went wrong, by S3's own code where it said one. Never the
// body as it came: it may echo the request
func (s *S3) failure(what, key string, res *http.Response) error {
	body, _ := io.ReadAll(io.LimitReader(res.Body, 4<<10))
	code := ""
	if m := codeRe.FindSubmatch(body); m != nil {
		code = " " + string(m[1])
	}
	return fmt.Errorf("storage: %s %s: the bucket answered %d%s", what, key, res.StatusCode, code)
}

func drain(res *http.Response) {
	io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	res.Body.Close()
}

// sign is AWS Signature Version 4, in the Authorization header: what the
// host, the time and the body's hash are, signed with a key derived from the
// secret for this day, region and service.
func (s *S3) sign(req *http.Request, payloadHash string, now time.Time) {
	stamp := now.UTC().Format("20060102T150405Z")
	req.Header.Set("X-Amz-Date", stamp)
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)
	host := req.URL.Host
	req.Host = host
	// a content type and a range are signed with the rest when there is one
	signedHeaders, headers := "", ""
	if t := req.Header.Get("Content-Type"); t != "" {
		signedHeaders, headers = "content-type;", "content-type:"+strings.TrimSpace(t)+"\n"
	}
	signedHeaders, headers = signedHeaders+"host", headers+"host:"+host+"\n"
	if r := req.Header.Get("Range"); r != "" {
		signedHeaders, headers = signedHeaders+";range", headers+"range:"+strings.TrimSpace(r)+"\n"
	}
	signedHeaders += ";x-amz-content-sha256;x-amz-date"
	headers += "x-amz-content-sha256:" + payloadHash + "\n" + "x-amz-date:" + stamp + "\n"
	canonical := strings.Join([]string{
		req.Method,
		encodePath(req.URL.Path),
		canonicalQuery(req.URL.Query()),
		headers,
		signedHeaders,
		payloadHash,
	}, "\n")
	scope := stamp[:8] + "/" + s.region + "/s3/aws4_request"
	req.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential="+s.accessKey+"/"+scope+
		", SignedHeaders="+signedHeaders+", Signature="+s.signature(canonical, stamp, scope))
}

func (s *S3) signature(canonical, stamp, scope string) string {
	digest := sha256.Sum256([]byte(canonical))
	toSign := "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + hex.EncodeToString(digest[:])
	key := mac([]byte("AWS4"+s.secretKey), stamp[:8])
	key = mac(key, s.region)
	key = mac(key, "s3")
	key = mac(key, "aws4_request")
	return hex.EncodeToString(mac(key, toSign))
}

func mac(key []byte, data string) []byte {
	var h hash.Hash = hmac.New(sha256.New, key)
	h.Write([]byte(data))
	return h.Sum(nil)
}

// encodePath is a path as S3 signs it: every byte but the unreserved ones and
// the slashes percent-encoded, once
func encodePath(p string) string {
	var b strings.Builder
	for i := 0; i < len(p); i++ {
		c := p[i]
		if c == '/' || unreserved(c) {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func encodeQueryPart(v string) string {
	var b strings.Builder
	for i := 0; i < len(v); i++ {
		c := v[i]
		if unreserved(c) {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func unreserved(c byte) bool {
	return 'A' <= c && c <= 'Z' || 'a' <= c && c <= 'z' || '0' <= c && c <= '9' || c == '-' || c == '_' || c == '.' || c == '~'
}

func canonicalQuery(q url.Values) string {
	parts := make([]string, 0, len(q))
	for k, vs := range q {
		for _, v := range vs {
			parts = append(parts, encodeQueryPart(k)+"="+encodeQueryPart(v))
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, "&")
}

// s3Object reads a file with a GET from where the reader is, and seeking
// elsewhere begins another: a video that is skipped through asks for the
// bytes it needs, and not the whole file again
type s3Object struct {
	s   *S3
	ctx context.Context
	// where the bucket has it: info.Key is what the caller asked for
	at   string
	info Info
	off  int64
	body io.ReadCloser
}

func (o *s3Object) Info() Info { return o.info }

func (o *s3Object) Read(p []byte) (int, error) {
	if o.off >= o.info.Size {
		return 0, io.EOF
	}
	if o.body == nil {
		req, err := http.NewRequestWithContext(o.ctx, http.MethodGet, o.s.objectURL(o.at).String(), nil)
		if err != nil {
			return 0, err
		}
		if o.off > 0 {
			req.Header.Set("Range", "bytes="+strconv.FormatInt(o.off, 10)+"-")
		}
		// the bytes read must be the ones Stat measured: a file replaced
		// between the two is refused, not spliced
		if o.info.ETag != "" {
			req.Header.Set("If-Match", o.info.ETag)
		}
		res, err := o.s.do(req, emptyHash)
		if err != nil {
			return 0, err
		}
		want := http.StatusOK
		if o.off > 0 {
			want = http.StatusPartialContent
		}
		if res.StatusCode != want {
			err := o.s.failure("get", o.at, res)
			res.Body.Close()
			return 0, err
		}
		o.body = res.Body
	}
	n, err := o.body.Read(p)
	o.off += int64(n)
	if err == io.EOF && o.off < o.info.Size {
		err = io.ErrUnexpectedEOF
	}
	return n, err
}

func (o *s3Object) Seek(offset int64, whence int) (int64, error) {
	var at int64
	switch whence {
	case io.SeekStart:
		at = offset
	case io.SeekCurrent:
		at = o.off + offset
	case io.SeekEnd:
		at = o.info.Size + offset
	default:
		return 0, errors.New("storage: seek: whence")
	}
	if at < 0 {
		return 0, errors.New("storage: seek before the start")
	}
	if at != o.off && o.body != nil {
		o.body.Close()
		o.body = nil
	}
	o.off = at
	return at, nil
}

func (o *s3Object) Close() error {
	if o.body != nil {
		err := o.body.Close()
		o.body = nil
		return err
	}
	return nil
}

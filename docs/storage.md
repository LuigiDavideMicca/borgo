# File storage

What this covers: where the bytes of an app's files live - a directory of the server, or a bucket of a service that speaks Amazon S3's protocol - and how an upload gets there: package `storage`, `borgo.Uploads` storing through it, a form received as it streams, and an address that lets a browser download a file from the bucket until it expires. New in 1.4. Who may read a file stays the app's decision, as it always was: a store knows keys and bytes, and nothing about people.

## A store

Package `github.com/LuigiDavideMicca/borgo/v2/storage` has one interface and two of it:

| Store | Where the files are | Made with |
| --- | --- | --- |
| `storage.Disk{Dir}` | a directory of this machine, a key's segments as its folders | the struct |
| `*storage.S3` | a bucket of AWS, MinIO, Garage, Ceph, Cloudflare R2, Backblaze B2, or any service that speaks S3 | `storage.NewS3(storage.S3Config{...})` |

`storage.FromEnv()` makes the one the environment names, so where the files go is a deployment's setting and not the code's:

```go
var store = mustStore()

func mustStore() storage.Store {
	s, err := storage.FromEnv()
	if err != nil {
		// a bucket half set up refuses the boot: it never falls back to the disk
		log.Fatal(err)
	}
	return s
}
```

| Variable | What it is |
| --- | --- |
| `BORGO_STORAGE` | `disk` (or unset) or `s3` |
| `BORGO_STORAGE_DIR` | the directory, for `disk`; required there |
| `BORGO_S3_ENDPOINT` | the service's address with its scheme and nothing after the host: `https://s3.eu-central-1.amazonaws.com`, `http://127.0.0.1:9000`. Without the bucket |
| `BORGO_S3_BUCKET` | the bucket: 3 to 63 lower-case letters, digits, dots and dashes |
| `BORGO_S3_ACCESS_KEY_ID`, `BORGO_S3_SECRET_ACCESS_KEY` | the keys the requests are signed with |
| `BORGO_S3_REGION` | the region the requests are signed for; unset is `us-east-1`, which MinIO and most services that are not AWS accept whatever they are |
| `BORGO_S3_PREFIX` | written before every key, to keep the app's files in a folder of a bucket that holds other things |
| `BORGO_S3_PATH_STYLE` | `true` puts the bucket in the path (`endpoint/bucket/key`), as MinIO wants, rather than in the host name |

Settings that are incomplete or malformed are an error naming each variable; nothing is sent anywhere. `(*storage.S3).Check(ctx)` asks the bucket whether it exists and the keys may use it - call it at boot, so a wrong setting is in the log at once and not at the first upload - and `(*storage.S3).Public(ctx)` says whether the bucket lists its contents to somebody who signs nothing, which a bucket of private files must not.

### What a store does

```go no-check
type Store interface {
	Put(ctx context.Context, key string, r io.Reader, size int64, opts PutOptions) (Info, error)
	Open(ctx context.Context, key string) (Object, error)
	Stat(ctx context.Context, key string) (Info, error)
	Delete(ctx context.Context, key string) error
	Name() string
}
```

- **`Put`** writes what `r` holds under `key`, replacing what was there. `size` is the number of bytes, or `-1` when it is not known: they are counted as they come. `PutOptions.Max` is the most bytes it takes; one more is `storage.ErrTooLarge`, and so is a body longer than `size`. A write that fails, is too large or is cancelled leaves nothing readable under the key and nothing half written beside it: a directory writes beside the name and moves the file onto it when it is whole, and a bucket is sent the whole file or nothing. `PutOptions.ContentType` is kept with the file in a bucket.
- **`Open`** is the file, to read and to seek in, as a download with a range asks; `storage.ErrNotFound` when there is none. A bucket's object reads with a `GET` from where the reader is, and a seek elsewhere begins another, so skipping through a video asks for the bytes it needs and not the whole file again.
- **`Stat`** is what is known without reading it: `Info{Key, Size, ModTime, ContentType, ETag}`. A bucket gives back the type `Put` was told; a directory keeps none and sniffs the first 512 bytes instead.
- **`Delete`** removes the file; one already gone is not an error.

**The keys.** `storage.ValidKey` is the only shape a store reads or writes: 1 to 1024 bytes of segments separated by `/`, each of letters, digits, `.`, `_` and `-`, none beginning or ending with a dot, none a name Windows keeps for a device, at most 16 of them. Anything else is `storage.ErrInvalidKey` before a byte is read or written, so no key a request carries climbs out of the directory or the prefix, names a hidden file or a part being written. A directory opens every file through an `os.Root` on `Dir`, so a symbolic link inside it never leads a key outside, and a link where a file should be is not found. Files are written `0600`, folders `0700`. A directory keeps a key as a file and its `/` as folders, so it cannot hold `a` beside `a/b` as a bucket can: the second `Put` is `storage.ErrKeyConflict`, and nothing is written. `Delete` takes the folders a key leaves empty with it, and deleting a name that is only a folder of other keys deletes nothing, as in a bucket. A key is its exact spelling on every disk: where the disk folds case - Windows, macOS - `avatars/ada` is not found while the store holds `Avatars/Ada`, deleting it deletes nothing, and a `Put` of it is `storage.ErrKeyConflict`, since the directory has one file for both where a bucket has two. On such a disk each call reads the names of the key's folders to tell; a disk that keeps case apart, as a Linux server's does, pays one more `lstat`.

**A bucket.** Five requests - put, head, get with a range, delete, and a look at the bucket - are written in the package and signed with AWS Signature Version 4, with no client library and nothing it depends on. Every body is sent with its length and the hash of its bytes, both signed. A body that can be read twice and whose size is known (a file of `BindMultipart`) is hashed where it lies; any other is counted and hashed once into a file of `S3Config.SpoolDir` (`os.TempDir()` by default), bounded by `Max`, and sent from there, so a large upload is never held in memory. One request carries up to 5 GiB. Objects are written with no ACL: the bucket stays private. Redirects are never followed, the secret never leaves the process - not in a request, an error or a log line - and an error from the bucket is said by its own code (`AccessDenied`, `NoSuchBucket`), never by echoing its body.

## Uploads through a store

`borgo.Uploads` stores through a store when its `Store` is set, with everything it already did: the sniffing, `Types`, the random 32-character key, and the headers `Serve` answers with. `Dir` is not read then.

```go
var photos = &borgo.Uploads{
	Store: store,
	Types: []string{"image/png", "image/jpeg", "image/webp"},
}
```

`Save`, `SaveReader`, `Serve`, `ServePreview` and `Remove` work as they did on a directory, wherever the store keeps the bytes; a store that does not answer is a `503` from `Serve`, with the error in the log and not in the answer. Apps with `Dir` alone change nothing.

### Folders, and copies of a file

An app keeps more than one kind of file in one store: attachments, faces, the small copies of pictures. Since 1.5.0 each kind has an `Uploads` of its own with a `Prefix`, the folder of the store - or of `Dir` - its files are kept in. The keys it hands out do not carry the folder, so `Stored.Key` stays 32 characters wherever the folder moves, and nothing of one folder is served or removed through another.

```go
var (
	attachments = &borgo.Uploads{Store: store}
	faces       = &borgo.Uploads{Store: store, Prefix: "avatars/", Types: []string{"image/png", "image/jpeg", "image/webp"}}
	thumbs      = &borgo.Uploads{Store: store, Prefix: "thumbs/", Types: []string{"image/png", "image/jpeg", "image/webp"}}
)

// keepThumb stores a smaller copy of a picture the app already keeps,
// next to nothing but its own kind, under the picture's key and a suffix
func keepThumb(ctx context.Context, picture borgo.Stored, small []byte) (borgo.Stored, error) {
	return thumbs.SaveAs(ctx, picture.Key+".640", picture.Name, bytes.NewReader(small), 4<<20)
}
```

`Prefix` is lower-case letters, digits, dots, dashes and underscores, in segments joined by slashes; the slash at its end may be left out. One that is not - `..`, a capital, a backslash - is refused by every call, and `Serve` answers `500` with the reason in the log.

`SaveAs(ctx, key, name, r, max)` is `SaveReader` under a key the app chose: a file's key and a suffix of its own, a dot and 1 to 16 lower-case letters, digits, dashes and underscores - `<key>.640`, `<key>.p1`. The copy is sniffed and checked against `Types` and `max` as an upload is, written again whole when it is made again, and `Serve`, `ServePreview`, `SignedURL` and `Remove` take its key as they take the file's. Removing a file does not remove its copies: each is removed by its own key.

New in 1.6, `Open(ctx, key)` reads a file back for the app itself - an export, the words in a document - as a [`storage.Object`](#what-a-store-does) the caller closes, from `Dir` or from the store, with the folder already in its place:

```go
// textOf is what a note's file says, to search it by
func textOf(ctx context.Context, key string) (string, error) {
	f, err := attachments.Open(ctx, key)
	if errors.Is(err, storage.ErrNotFound) {
		return "", nil // removed in the meantime
	}
	if err != nil {
		return "", err
	}
	defer f.Close()
	var text bytes.Buffer
	_, err = text.ReadFrom(f)
	return text.String(), err
}
```

It takes the keys `Serve` takes: whatever `Serve` answers `404` is `storage.ErrNotFound`, a string that is no key included. Who may read the file is the handler's to decide, as it is for `Serve`.

`SaveContext(ctx, f)` and `SaveReaderContext(ctx, name, r, max)` are `Save` and `SaveReader` with the request's context, so a client that leaves in the middle of an upload ends the write to the bucket and nothing is kept. `Receive` always wrote with the request's.

### A form received as it streams

`BindMultipart` parses the whole form before the handler sees it, spilling files past 8 MiB to temporary files, and gives a typed struct. `(*Uploads).Receive` is the other way, for a route that takes a large file: it reads the body as it arrives and hands each file part from the connection to the store, sniffed and checked as `Save` checks it, without holding it in memory or writing it twice.

```go
var videos = &borgo.Uploads{Store: store, Types: []string{"video/mp4", "video/webm"}, MaxSize: 500 << 20}

func init() {
	borgo.Handle("POST /api/videos", borgo.Authed(func(w http.ResponseWriter, r *http.Request) {
		got, err := videos.Receive(w, r)
		if err != nil {
			borgo.BindError(w, err)
			return
		}
		video, ok := got.File("video")
		if !ok {
			http.Error(w, "a video is required", http.StatusBadRequest)
			return
		}
		title := got.Values.Get("title")
		// keep video (a borgo.Stored) and title beside the owner
		borgo.JSON(w, http.StatusCreated, map[string]string{"key": video.Key, "title": title})
	}))
}
```

`Received` has the text fields in `Values` and the stored files in `Files`, by field, in the order they came; `File(field)` is the first. A file input left empty is no file. The body is bounded by `BORGO_MAX_BODY`, as every body of the public port is - raise it for a route of large files, and the reverse proxy's limit with it - and each file by `MaxSize` too, when it is set lower. At most 1000 parts, 64 files and 1 MiB of text. Over any of them, when a file is refused, or when the client stops sending, every file the call had stored is removed again, and the error says why: `BindError` answers `413` for a size, `415` for a type `Types` does not list or a body that is not `multipart/form-data`, `400` for the rest.

The route has no generated request type, since nothing describes the body to `borgogen`; a page's action that sends a file through the typed client uses a `BindMultipart` route, as [uploads](typed-bridge.md#uploads-borgobindmultipart) shows, and that route can `Save` into the same store.

### An address that expires

A bucket can hand out an address that answers a `GET` for one file until a time, without the app in between: `(*Uploads).SignedURL(ctx, stored, ttl)`.

```go
func downloadVideo(w http.ResponseWriter, r *http.Request, video borgo.Stored) {
	// the caller has decided this request may have it, as before Serve
	addr, err := videos.SignedURL(r.Context(), video, 10*time.Minute)
	if err != nil {
		videos.Serve(w, r, video)
		return
	}
	http.Redirect(w, r, addr, http.StatusSeeOther)
}
```

The address answers with the type the file sniffed as, `inline` for PNG, JPEG, GIF and WebP and as an attachment under its cleaned name for everything else, like `Serve`. It lives from a second to seven days (`storage.MaxSignedTTL`), is signed with AWS Signature Version 4 in its query, and is made without a request to the bucket. It is a bearer token: whoever holds it reads the file until it expires, and nothing revokes it sooner but changing the keys. Hand it to the person the app has just authorized, as `Serve` would have answered them, and keep the time short. A store that cannot sign one - a directory - answers `storage.ErrUnsupported`; the store's own `SignedURL` (`storage.Signer`) does the same for a key of the app's naming.

The bucket is another origin, so what it serves never runs as the app: a file opened from it is a page of the bucket's host. Its own `Content-Security-Policy` is not the app's, which is why the address forces the type and the disposition.

## Pictures of the store

A picture kept in a store can be shown resized by `/_image`, at the widths [`images.ts`](images.md#a-picture-named-at-run-time) allows, once the app says which keys may be shown and to whom:

```go
func init() {
	borgo.ServeImagesFrom(store, borgo.ImageAccess{
		Allow:  func(r *http.Request, key string) bool { return strings.HasPrefix(key, "avatars/") },
		Shared: func(key string) bool { return strings.HasPrefix(key, "avatars/") },
	})
}
```

## Testing against a bucket

The package's own suite runs against a MinIO in Docker. MinIO no longer publishes `minio/minio` on Docker Hub; the image here is Chainguard's build of the same server, public and rebuilt as MinIO releases, which runs as a user that is not root and so keeps its data under `/tmp`. Any S3-compatible server at `BORGO_TEST_S3_ENDPOINT` will do. CI runs this on every push, with `BORGO_TEST_S3_REQUIRED=1`, which makes a missing bucket a failure instead of a skip:

```sh
docker run -d --rm -p 127.0.0.1:9100:9000 -e MINIO_ROOT_USER=borgo -e MINIO_ROOT_PASSWORD=borgo-secret-key cgr.dev/chainguard/minio server /tmp/data
BORGO_TEST_S3_ENDPOINT=http://127.0.0.1:9100 BORGO_TEST_S3_ACCESS_KEY=borgo BORGO_TEST_S3_SECRET_KEY=borgo-secret-key go test ./storage
```

An app tests its own handlers against `storage.Disk` on a `t.TempDir()`: what a handler relies on is the same in either store.

## More than one instance

A bucket is the answer [more than one instance](more-than-one-instance.md#uploads) asks for: every instance reads and writes the same files, with no share to mount and no user to agree on. A directory still needs storage every instance sees, mounted at the same path.

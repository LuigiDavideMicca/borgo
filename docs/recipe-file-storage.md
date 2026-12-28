# File storage beyond local disk

From 1.4, `borgo.Uploads` stores through a [`storage.Store`](storage.md) when its `Store` is set - a bucket of an S3-compatible service, with `storage.FromEnv()` - keeping the sniffing, the keys and the headers. Without one, it reads and writes files in `Dir`, and what can be changed is where `Dir` is:

```go
// every instance mounts the same share at this path
var shared = borgo.Uploads{
	Dir:   "/data/uploads",
	Types: []string{"image/png", "image/jpeg", "application/pdf"},
}
```

A network file system or a volume attached to every instance, mounted at the same path, is the whole change: `Save`, `SaveReader`, `Serve`, `ServePreview` and `Remove` work as on one disk. The files are created `0600` in a directory created `0700`, so every instance has to run as the same user.

For an object store `Uploads` does not drive - one with no S3 protocol - the app owns what `Uploads` decided for it. Here is the list, so that nothing on it is dropped by accident:

- **What the bytes are.** `Save` sniffs the content (`http.DetectContentType`) and refuses what `Types` does not list. The client's `Content-Type` is a claim.
- **The name they live under.** A random key, never the client's file name.
- **The headers a download goes out with.** The sniffed type with `X-Content-Type-Options: nosniff`; `Content-Disposition: attachment` for everything but PNG, JPEG, GIF and WebP; `Content-Security-Policy: default-src 'none'; sandbox`; `Cache-Control: private, no-cache`. An object served straight from a bucket carries whatever was set on the object, so these go on at upload time, or the app streams the object through a handler that sets them.
- **Who may download.** Already yours with `Uploads`, and still yours: a link to a bucket is not an authorization.

One arrangement keeps the first two: let `Save` take the upload as it does now — the file it writes is `Dir/<Key>` — then copy that file to the store under the same key and `Remove` the local one. The sniffed type and the size are in the `Stored` it returned. Serving is then entirely the app's, with the headers above.

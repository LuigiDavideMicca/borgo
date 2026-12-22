package borgo

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"
)

// Received is what Receive read from a form: its text fields, and the files
// it stored, by the name of their field, in the order they came.
type Received struct {
	Values url.Values
	Files  map[string][]Stored
}

// File is the first file stored for the field, and whether there was one.
func (rc *Received) File(field string) (Stored, bool) {
	if rc == nil || len(rc.Files[field]) == 0 {
		return Stored{}, false
	}
	return rc.Files[field][0], true
}

const (
	// what Receive takes of a form at most: the parts, the files, and the text
	// of every field that is not a file, together
	receiveMaxParts = 1000
	receiveMaxFiles = 64
	receiveMaxText  = 1 << 20
)

// storeError is a file that was sent whole and could not be kept: the
// server's trouble, not the client's, so BindError answers it 500 and logs it
type storeError struct{ err error }

func (e *storeError) Error() string { return e.err.Error() }
func (e *storeError) Unwrap() error { return e.err }

// sentReader remembers whether reading what the client sent is what failed
type sentReader struct {
	r   io.Reader
	err error
}

func (s *sentReader) Read(p []byte) (int, error) {
	n, err := s.r.Read(p)
	if err != nil && err != io.EOF {
		s.err = err
	}
	return n, err
}

var errTooManyParts = errors.New("multipart form: too many parts")

// Receive reads a multipart/form-data body as it arrives and stores each file
// in it as Save would - sniffed, checked against Types, under a random key, in
// Dir or in Store - without holding it in memory or spilling it to a
// temporary file first: a part goes from the connection to the store. The
// text fields come back in Values.
//
// It is what BindMultipart is not, for a large file: BindMultipart parses the
// whole form before the handler sees it, and is typed; Receive streams, and
// is not. Use it in a route that takes the upload itself:
//
//	borgo.Handle("POST /api/videos", func(w http.ResponseWriter, r *http.Request) {
//		got, err := videos.Receive(w, r)
//		if err != nil {
//			borgo.BindError(w, err)
//			return
//		}
//		video, ok := got.File("video")
//		...
//	})
//
// The body is bounded by BORGO_MAX_BODY, as every body of the public port is;
// each file by MaxSize too, when it is set lower. At most 1000 parts, 64 files
// and 1 MiB of text. Over any of them, or when the client stops sending, or
// when a file is refused, every file this call stored is removed again and the
// error says why: BindError answers 413 for a size, 415 for a type Types does
// not list or a body that is not multipart/form-data, 400 for the rest.
func (u *Uploads) Receive(w http.ResponseWriter, r *http.Request) (*Received, error) {
	ct, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || ct != "multipart/form-data" {
		return nil, errMultipartContentType
	}
	limit, err := envMaxBody()
	if err != nil {
		return nil, err
	}
	if limit > 0 && r.Body != nil {
		r.Body = http.MaxBytesReader(w, r.Body, limit)
	}
	// -1 is no limit, for save
	perFile := int64(-1)
	if u.MaxSize > 0 {
		perFile = u.MaxSize
	}
	if limit > 0 && (perFile < 0 || limit < perFile) {
		perFile = limit
	}
	mr, err := r.MultipartReader()
	if err != nil {
		return nil, fmt.Errorf("multipart form: %w", err)
	}
	got := &Received{Values: url.Values{}, Files: map[string][]Stored{}}
	fail := func(err error) (*Received, error) {
		for _, files := range got.Files {
			for _, f := range files {
				u.Remove(f.Key)
			}
		}
		return nil, err
	}
	parts, files, text := 0, 0, 0
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			return got, nil
		}
		if err != nil {
			return fail(fmt.Errorf("multipart form: %w", err))
		}
		parts++
		if parts > receiveMaxParts {
			part.Close()
			return fail(fmt.Errorf("%w: more than %d", errTooManyParts, receiveMaxParts))
		}
		name := part.FormName()
		if name == "" {
			part.Close()
			continue
		}
		_, params, _ := mime.ParseMediaType(part.Header.Get("Content-Disposition"))
		if filename, isFile := params["filename"]; isFile {
			// a file input left empty sends a part named "" with nothing in it
			if filename == "" {
				io.Copy(io.Discard, io.LimitReader(part, 1))
				part.Close()
				continue
			}
			files++
			if files > receiveMaxFiles {
				part.Close()
				return fail(fmt.Errorf("%w: more than %d files", errTooManyParts, receiveMaxFiles))
			}
			sent := &sentReader{r: part}
			stored, err := u.save(r.Context(), sent, "", filename, -1, perFile)
			part.Close()
			if err != nil {
				if sent.err == nil && !errors.Is(err, ErrUploadType) && !errors.Is(err, ErrUploadTooLarge) && r.Context().Err() == nil {
					err = &storeError{err}
				}
				return fail(err)
			}
			got.Files[name] = append(got.Files[name], stored)
			continue
		}
		value, err := io.ReadAll(io.LimitReader(part, int64(receiveMaxText-text)+1))
		part.Close()
		if err != nil {
			return fail(fmt.Errorf("multipart form: %w", err))
		}
		text += len(value)
		if text > receiveMaxText {
			return fail(multipart.ErrMessageTooLarge)
		}
		// as BindMultipart refuses it: what goes in a text column holds none
		if bytes.IndexByte(value, 0) >= 0 || strings.IndexByte(name, 0) >= 0 {
			return fail(&nulFieldError{field: name})
		}
		got.Values.Add(name, string(value))
	}
}

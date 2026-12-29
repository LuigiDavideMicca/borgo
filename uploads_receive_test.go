package borgo

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/LuigiDavideMicca/borgo/v2/storage"
)

func TestReceiveIntoAStoreThatFailsIsTheServers(t *testing.T) {
	u := &Uploads{Store: brokenStore{storage.Disk{Dir: t.TempDir()}}}
	_, err := u.Receive(httptest.NewRecorder(), receiveRequest(t, receivePart{"photo", "a.png", pngUpload}))
	if !errors.Is(err, errBrokenStore) {
		t.Fatalf("the store's own error is not in %v", err)
	}
	rec := httptest.NewRecorder()
	BindError(rec, err)
	if rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "bucket.internal") {
		t.Errorf("answered %d %s", rec.Code, rec.Body.String())
	}
}

func TestReceiveCutShortIsStillTheClients(t *testing.T) {
	u := &Uploads{Store: storage.Disk{Dir: t.TempDir()}}
	req := receiveRequest(t, receivePart{"photo", "a.png", pngUpload})
	raw, _ := io.ReadAll(req.Body)
	req.Body = io.NopCloser(strings.NewReader(string(raw[:len(raw)-200])))
	_, err := u.Receive(httptest.NewRecorder(), req)
	rec := httptest.NewRecorder()
	BindError(rec, err)
	if err == nil || rec.Code != http.StatusBadRequest {
		t.Errorf("%v answered %d", err, rec.Code)
	}
}

var errBrokenStore = errors.New("storage: put bucket.internal: refused")

type brokenStore struct{ storage.Store }

func (brokenStore) Put(_ context.Context, _ string, r io.Reader, _ int64, _ storage.PutOptions) (storage.Info, error) {
	if _, err := io.Copy(io.Discard, r); err != nil {
		return storage.Info{}, err
	}
	return storage.Info{}, errBrokenStore
}

// Receive's text goes where BindMultipart's does, and is refused as it is
func TestReceiveRefusesANulInText(t *testing.T) {
	dir := t.TempDir()
	u := &Uploads{Dir: dir}
	_, err := u.Receive(httptest.NewRecorder(), receiveRequest(t, receivePart{"photo", "a.png", pngUpload}, receivePart{"title", "\x00", []byte("a\x00b")}))
	rec := httptest.NewRecorder()
	BindError(rec, err)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "title") {
		t.Errorf("%v answered %d %s", err, rec.Code, rec.Body.String())
	}
	if n := spilled(t, dir); n != 0 {
		t.Errorf("%d file(s) of a refused form kept", n)
	}
}

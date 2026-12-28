//go:build !windows

package borgo

import (
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// a private key others on the machine can read is refused at boot, by its
// own mode and through a symlink to it, and is not changed to at a reload
func TestAKeyOthersCanReadIsRefused(t *testing.T) {
	logs := quietLog(t)
	pair, next := goodPair(t, "one"), goodPair(t, "next")
	certFile, keyFile := tlsEnv(t, pair)
	for _, mode := range []os.FileMode{0o640, 0o604, 0o644, 0o660} {
		if err := os.Chmod(keyFile, mode); err != nil {
			t.Fatal(err)
		}
		if cert, err := tlsFromEnv(); cert != nil || err == nil || !strings.Contains(err.Error(), "BORGO_E3112") {
			t.Errorf("a key of mode %04o: %v, %v", mode, cert, err)
		}
	}
	// certbot's layout: live/privkey.pem is a link into archive/
	link := filepath.Join(t.TempDir(), "privkey.pem")
	if err := os.Symlink(keyFile, link); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BORGO_TLS_KEY", link)
	if cert, err := tlsFromEnv(); cert != nil || err == nil || !strings.Contains(err.Error(), "BORGO_E3112") {
		t.Errorf("a link to a key of mode 0660: %v, %v", cert, err)
	}
	for _, mode := range []os.FileMode{0o600, 0o400} {
		os.Chmod(keyFile, mode)
		if cert, err := tlsFromEnv(); cert == nil || err != nil {
			t.Errorf("a link to a key of mode %04o: %v, %v", mode, cert, err)
		}
	}
	os.Chmod(keyFile, 0o600)
	cert, err := tlsFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	var skew atomic.Int64
	cert.now = func() time.Time { return time.Now().Add(time.Duration(skew.Add(int64(2 * time.Second)))) }
	// a renewal that leaves the key open to the group: not changed to
	writeTestFile(t, certFile, next.certPEM)
	writeTestFile(t, keyFile, next.keyPEM)
	os.Chmod(keyFile, 0o640)
	if got, _ := cert.certificate(nil); got.Leaf.Subject.CommonName != "one" {
		t.Errorf("a renewal with a key of mode 0640 was taken: %q", got.Leaf.Subject.CommonName)
	}
	if !strings.Contains(logs.String(), "BORGO_E3112") || !strings.Contains(logs.String(), "is kept and still served") {
		t.Errorf("the refused reload was not said: %q", logs.String())
	}
	// the files are read again at every look while they do not load, so the
	// mode put right is enough: no write has to follow it
	os.Chmod(keyFile, 0o600)
	if got, _ := cert.certificate(nil); got.Leaf.Subject.CommonName != "next" {
		t.Errorf("the repaired renewal was not taken: %q", got.Leaf.Subject.CommonName)
	}
}

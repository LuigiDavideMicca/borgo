package mail

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Dir is the transport of a developer's machine: a letter is a file of the
// directory, to open in a mail program or read as text. Nothing is sent to
// anybody. It is a Mailer like the others, so what it refuses is what they
// refuse.
type Dir struct {
	// created when it is not there; a path of the app's, never a visitor's
	Path string
	// the sender of a Message that names none
	From string
}

// Send writes the message as <time>-<random>.eml, readable by this user
// alone: a letter in development holds what one in production holds. The
// blind copies, which no message names, are a first line of the file,
// X-Borgo-Bcc, for the developer to see.
func (d Dir) Send(ctx context.Context, m Message) error {
	if d.Path == "" {
		return errors.New("mail: a Dir transport with no Path")
	}
	e, err := Compose(withFrom(ctx, m, d.From))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(d.Path, 0o700); err != nil {
		return err
	}
	id := make([]byte, 6)
	rand.Read(id)
	name := time.Now().UTC().Format("20060102-150405.000") + "-" + hex.EncodeToString(id) + ".eml"
	data := e.Data
	if len(m.Bcc) > 0 {
		// the addresses as Compose read them: the last of the envelope's
		hidden := e.To[len(e.To)-len(m.Bcc):]
		data = append([]byte("X-Borgo-Bcc: "+strings.Join(hidden, ", ")+"\r\n"), data...)
	}
	// written whole or not at all: a mail program watching the directory
	// never opens half a letter
	tmp := filepath.Join(d.Path, "."+name+".tmp")
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, filepath.Join(d.Path, name)); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

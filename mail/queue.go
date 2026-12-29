package mail

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/LuigiDavideMicca/borgo/v2/jobs"
)

// QueueOptions is how the letters of a Queue are sent. Every zero value is
// a default.
type QueueOptions struct {
	// the kind the letters are jobs of: "mail"
	Kind string
	// sends before a letter is dead, the first included: 8
	Attempts int
	// the wait before the second send, doubled after each up to MaxBackoff:
	// a minute, and an hour
	Backoff    time.Duration
	MaxBackoff time.Duration
	// how long one send may take: a minute
	Timeout time.Duration
	// letters sent at once by one process: 2
	Concurrency int
}

// Queued is a Mailer that sends nothing itself: a letter is a job of the
// queue, sent by the transport after the request, tried again when the
// transport fails, and dead - kept for an admin to read and retry - when it
// was refused for good or failed every time.
type Queued struct {
	queue     *jobs.Queue
	db        jobs.Executor
	kind      string
	transport Mailer
	warned    sync.Once
}

// Sealed says whether what a letter says is kept sealed in the jobs table:
// whether the queue has a Seal and an Open. Package account asks, before it
// queues a letter that carries a link.
func (s *Queued) Sealed() bool { return s.queue.Seal != nil && s.queue.Open != nil }

// plain warns, once for a Queued, that its letters are kept as they are. It
// is said the first time a letter is enqueued or run and not when Queue is
// called: Seal is a field of the queue, and may be set after
func (s *Queued) plain() {
	if s.Sealed() {
		return
	}
	s.warned.Do(func() {
		slog.Warn("borgo mail: the letters of this queue are kept in the borgo_jobs table as they are, readable by whoever can read the table, until they are sent - set the queue's Seal and Open before a letter that carries a link or a code is queued", "kind", s.kind)
	})
}

// Queue registers the kind that sends letters through transport on q, and
// returns the Mailer that enqueues them. Before q.Start, like any Register;
// db is the database the queue is on, for Send, which has no transaction.
//
// What a letter says is in the borgo_jobs table until it is sent - and a
// reset link is a key to an account. Set q.Seal and q.Open, as the jobs
// page says, before such a letter is queued: a queue without them warns in
// the log the first time it is used, and package account refuses to send
// its letters through one.
func Queue(q *jobs.Queue, db jobs.Executor, transport Mailer, o QueueOptions) *Queued {
	if q == nil || db == nil || transport == nil {
		panic("mail: Queue needs a queue, its database and a transport")
	}
	if o.Kind == "" {
		o.Kind = "mail"
	}
	if o.Attempts < 1 {
		o.Attempts = 8
	}
	if o.Backoff <= 0 {
		o.Backoff = time.Minute
	}
	if o.MaxBackoff <= 0 {
		o.MaxBackoff = time.Hour
	}
	if o.Concurrency < 1 {
		o.Concurrency = 2
	}
	s := &Queued{queue: q, db: db, kind: o.Kind, transport: transport}
	q.Register(jobs.Kind{
		Name: o.Kind, Concurrency: o.Concurrency, Attempts: o.Attempts,
		Backoff: o.Backoff, MaxBackoff: o.MaxBackoff, Timeout: o.Timeout, Run: s.run,
	})
	return s
}

func (s *Queued) run(ctx context.Context, j jobs.Job) error {
	s.plain()
	var m Message
	if err := json.Unmarshal([]byte(j.Payload), &m); err != nil {
		// it will read no better next time
		return jobs.Permanent(fmt.Errorf("mail: the job does not hold a message: %w", err))
	}
	err := s.transport.Send(ctx, m)
	if errors.Is(err, ErrInvalid) || errors.Is(err, ErrRejected) {
		return jobs.Permanent(err)
	}
	return err
}

// Send is Mailer's: the letter is enqueued under a key of its own, on the
// database, and sent in a moment. A message no transport could send is
// refused here, with ErrInvalid, and not enqueued to die later - but for
// one with no From, which is the transport's to give.
func (s *Queued) Send(ctx context.Context, m Message) error {
	key := make([]byte, 16)
	if _, err := rand.Read(key); err != nil {
		return err
	}
	_, err := s.SendKeyed(ctx, s.db, hex.EncodeToString(key), m)
	return err
}

// SendKeyed enqueues the letter in ex - the transaction of the change the
// letter is about, so that both are kept or neither - under a key that
// makes it one letter: enqueued again with the same key, by a retried
// request or a second click, it is not written, and false says so. After
// the commit of a transaction, call the queue's Wake.
func (s *Queued) SendKeyed(ctx context.Context, ex jobs.Executor, key string, m Message) (bool, error) {
	raw, err := s.payload(m)
	if err != nil {
		return false, err
	}
	return s.queue.Enqueue(ctx, ex, s.kind, key, raw)
}

// SendAt is SendKeyed for a letter that is not sent before at: the
// reminder a day before, the second letter three days after the first.
func (s *Queued) SendAt(ctx context.Context, ex jobs.Executor, key string, m Message, at time.Time) (bool, error) {
	raw, err := s.payload(m)
	if err != nil {
		return false, err
	}
	return s.queue.EnqueueAt(ctx, ex, s.kind, key, raw, at)
}

func (s *Queued) payload(m Message) (string, error) {
	s.plain()
	check := m
	if check.From == "" {
		// the transport's own sender is not known here: any address stands
		// in for it, so that everything else is checked now
		check.From = "sender@localhost.invalid"
	}
	if _, err := Compose(check); err != nil {
		return "", err
	}
	raw, err := json.Marshal(m)
	return string(raw), err
}

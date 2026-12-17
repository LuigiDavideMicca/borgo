package borgo

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"testing"
	"time"
)

// a driver of nothing: enough for database/sql to open, pool and hand out
// connections, which is all PoolConn is about
type nothingDriver struct{}
type nothingConn struct{}

func (nothingDriver) Open(string) (driver.Conn, error)  { return nothingConn{}, nil }
func (nothingConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("no statements") }
func (nothingConn) Close() error                        { return nil }
func (nothingConn) Begin() (driver.Tx, error)           { return nil, errors.New("no transactions") }

func init() { sql.Register("borgo-nothing", nothingDriver{}) }

// I2 of the attack round of 1.4.3: a pool held by a slow route made every
// other route wait with no end. PoolConn bounds the wait for a connection
func TestPoolConnWaitsOnlySoLongForAConnection(t *testing.T) {
	db, err := sql.Open("borgo-nothing", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	held, err := PoolConn(context.Background(), db, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err = PoolConn(context.Background(), db, 50*time.Millisecond)
	if !errors.Is(err, ErrPoolBusy) {
		t.Fatalf("a dry pool gave %v, want ErrPoolBusy", err)
	}
	if took := time.Since(start); took < 40*time.Millisecond || took > 2*time.Second {
		t.Errorf("waited %s for a 50ms bound", took)
	}
	// the client went away first: its own error, not the pool's
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := PoolConn(ctx, db, time.Second); errors.Is(err, ErrPoolBusy) || !errors.Is(err, context.Canceled) {
		t.Errorf("a cancelled request gave %v", err)
	}
	// given back, the connection is the next caller's, and it outlives the wait
	held.Close()
	conn, err := PoolConn(context.Background(), db, 50*time.Millisecond)
	if err != nil {
		t.Fatalf("a free pool gave %v", err)
	}
	time.Sleep(80 * time.Millisecond)
	if err := conn.Raw(func(any) error { return nil }); err != nil {
		t.Errorf("the connection ended with the wait: %v", err)
	}
	conn.Close()
}

package borgo

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// A bounded wait for a connection of a database/sql pool. database/sql
// waits for a free connection for as long as the context lets it, and a
// request's context lives as long as the client: once every connection of
// the pool is held - by a slow route, by transactions waiting on one lock -
// every other route of the app waits behind them, with no answer and no
// end. One account dripping 30 uploads into a route that read its body
// inside a transaction held a pool of 25 for as long as it liked, and every
// other person's page waited too (I2 of the attack round of 1.5.0).
//
// The fix of such a route is the route's: read the body before the
// transaction begins. What the framework adds is the bound under every
// route, so that a pool run dry is a quick 503 and not an outage.

// ErrPoolBusy is what PoolConn returns when no connection of the pool came
// free within its wait. Answer it 503 with Retry-After: the database is
// busy, not broken.
var ErrPoolBusy = errors.New("borgo: no database connection came free in time")

// PoolConn takes one connection of db's pool for the work of a request,
// waiting at most wait for one, and ErrPoolBusy past it. Only the wait is
// bounded: the connection is the caller's for as long as the work takes, and
// what is done on it runs under the context the caller passes there - the
// request's, normally. Close it when done, which gives it back.
//
//	conn, err := borgo.PoolConn(r.Context(), db.DB, 2*time.Second)
//	if errors.Is(err, borgo.ErrPoolBusy) {
//		w.Header().Set("Retry-After", "1")
//		borgo.Error(w, http.StatusServiceUnavailable, map[string]string{"error": "busy, try again"})
//		return
//	}
//	if err != nil { ... }
//	defer conn.Close()
//	tx, err := conn.BeginTx(r.Context(), nil)
//
// A wait of 0 or less is no bound: db.Conn as it is. A context that ends
// first - the client went away - is its own error, not ErrPoolBusy.
func PoolConn(ctx context.Context, db *sql.DB, wait time.Duration) (*sql.Conn, error) {
	if wait <= 0 {
		return db.Conn(ctx)
	}
	// the bound is on the wait alone: db.Conn's context is read until a
	// connection is handed over, and the connection does not end with it
	waitCtx, cancel := context.WithTimeoutCause(ctx, wait, ErrPoolBusy)
	defer cancel()
	conn, err := db.Conn(waitCtx)
	if err == nil {
		return conn, nil
	}
	if ctx.Err() == nil && errors.Is(context.Cause(waitCtx), ErrPoolBusy) {
		return nil, fmt.Errorf("%w (%s, with %d of %d open in use)", ErrPoolBusy, wait, db.Stats().InUse, db.Stats().MaxOpenConnections)
	}
	return nil, err
}

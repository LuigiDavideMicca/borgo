package jobs

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// The jobs of an app with tenants (//borgo:tenant). A job is written with the
// tenant of the context it was enqueued with, inside its key, and runs with
// that tenant in its context: nothing is asked of the code that enqueues, and
// "invoice-7" of one tenant is not "invoice-7" of another. An app without
// tenants has the keys it always had.

// what a tenant's rows start with: under a name of borgo's, so a key an app
// without tenants has always written is never read as one
const rowMark = "borgo:"

// rowKey is the key as the table has it
func rowKey(ctx context.Context, key string) (string, error) {
	scope, err := tenant.Scope(ctx)
	if err != nil {
		return "", fmt.Errorf("jobs: %s was not enqueued: %w", key, err)
	}
	if scope == "" {
		return key, nil
	}
	return rowMark + scope + key, nil
}

// ofRow is whose a row is, "" for nobody's and "*" for work across tenants,
// and the key as it was given
func ofRow(row string) (id, key string) {
	if rest, ok := strings.CutPrefix(row, rowMark); ok {
		if id, key = tenant.Split(rest); id != "" {
			return id, key
		}
	}
	return "", row
}

// mine is what the rows a context may read start with: "" is every row, of an
// app without tenants and of work across them
func mine(ctx context.Context) (string, error) {
	scope, err := tenant.Scope(ctx)
	if err != nil || scope == "" || tenant.IsAcross(ctx) {
		return "", err
	}
	return rowMark + scope, nil
}

// owns says whether the job of an id is one the context may touch. An id is
// never given twice, so the answer holds for the statement that follows
func (q *Queue) owns(ctx context.Context, sq *queries, id int64) (bool, error) {
	of, err := mine(ctx)
	if err != nil || of == "" {
		return err == nil, err
	}
	var n int
	err = q.db.QueryRowContext(ctx, "select count(*) from borgo_jobs where id = "+sq.mark(1)+" and key like "+sq.mark(2), id, of+"%").Scan(&n)
	return n == 1, err
}

// context is what a run of the job is given: the tenant it was enqueued for,
// as it is now. One the app no longer has ends the job, not run
func (j *Job) context(ctx context.Context) (context.Context, error) {
	ctx, err := tenant.Resume(ctx, j.Tenant, tenant.Finder())
	if errors.Is(err, tenant.ErrGone) {
		return nil, Permanent(fmt.Errorf("not run: the tenant %s is no longer there: %w", j.Tenant, err))
	}
	if err != nil {
		return nil, fmt.Errorf("not run: its tenant could not be looked up: %w", err)
	}
	return ctx, nil
}

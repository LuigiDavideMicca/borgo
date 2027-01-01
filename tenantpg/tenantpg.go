// Package tenantpg opens a Postgres transaction that knows its tenant, for an
// app with //borgo:tenant whose tables have row level security. borgo keeps
// its own stores apart by itself; the app's tables are the app's, and this is
// the one line that is easy to forget there (docs/tenancy.md).
package tenantpg

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/LuigiDavideMicca/borgo/v2/internal/tenant"
)

// Setting is the name a policy reads: current_setting('borgo.tenant', true),
// null or empty outside a Tx, which no tenant_id is equal to.
const Setting = "borgo.tenant"

// Tx runs do in a transaction whose Setting is the tenant of ctx, and commits
// it when do returns no error. The setting is the transaction's own (set_config
// with true): a connection goes back to the pool knowing no tenant, behind
// PgBouncer too.
//
// It is an error for a context that names no tenant, and for one across them:
// work on every tenant's rows is for a role the policies let through.
//
// A policy binds neither a superuser, nor a role with BYPASSRLS, nor the
// table's owner unless the table is under "force row level security": Tx
// cannot tell, and Check can.
func Tx(ctx context.Context, db *sql.DB, do func(tx *sql.Tx) error) error {
	if !tenant.On() {
		return errors.New("tenantpg: the app has no function under //borgo:tenant")
	}
	t := tenant.From(ctx)
	if t == nil {
		if tenant.IsAcross(ctx) {
			return tenant.ErrOne
		}
		return tenant.ErrNone
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	// after a commit it does nothing; before one it is a panic's, or an error's
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "select set_config('"+Setting+"', $1, true)", t.ID); err != nil {
		return fmt.Errorf("tenantpg: the transaction was not given its tenant: %w", err)
	}
	if err := do(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// Check says what is wrong with the way tables are held, for a boot or a test:
// that the role of db goes past row level security, or that a table has none,
// or does not force it on its owner. A table is named as the app's queries
// name it.
func Check(ctx context.Context, db *sql.DB, tables ...string) error {
	var past bool
	if err := db.QueryRowContext(ctx, "select rolsuper or rolbypassrls from pg_roles where rolname = current_user").Scan(&past); err != nil {
		return err
	}
	var wrong []error
	if past {
		wrong = append(wrong, errors.New("tenantpg: the role of this connection goes past every row level security policy (superuser or bypassrls): the app needs one of its own"))
	}
	for _, table := range tables {
		var on, forced, owned bool
		err := db.QueryRowContext(ctx, "select relrowsecurity, relforcerowsecurity, pg_has_role(current_user, relowner, 'MEMBER') from pg_class where oid = to_regclass($1)", table).Scan(&on, &forced, &owned)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			wrong = append(wrong, fmt.Errorf("tenantpg: there is no table %s", table))
		case err != nil:
			return err
		case !on:
			wrong = append(wrong, fmt.Errorf("tenantpg: %s has no row level security: alter table %s enable row level security", table, table))
		case owned && !forced:
			wrong = append(wrong, fmt.Errorf("tenantpg: %s is this role's own, and its policies do not bind it: alter table %s force row level security", table, table))
		}
	}
	return errors.Join(wrong...)
}

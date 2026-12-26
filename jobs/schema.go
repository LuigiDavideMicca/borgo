package jobs

// SchemaUpgrade turns the borgo_jobs table of borgo 1.x into Schema, for a
// migration of the app's own: a column, history, the runs that failed, and
// what a job that waits for others needs - two columns, an index that is
// empty until one does, and the borgo_job_deps table. On Postgres 11 or later
// it rewrites nothing, and a 1.x process goes on working on the table after
// it, so it is applied before the new version is deployed.
const SchemaUpgrade = `alter table borgo_jobs add column history text not null default '';
` + schemaUpgradeAfter + `create table borgo_job_deps (
    job_id     bigint not null,
    after_id   bigint not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
`

// what a job that waits for others added to borgo_jobs itself, the same text
// on both: the statements a table that already has history is given
const schemaUpgradeAfter = `alter table borgo_jobs add column waiting integer not null default 0;
alter table borgo_jobs add column awaited integer not null default 0;
create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1;
`

// SchemaUpgradeSQLite is SchemaUpgrade for a table made by SchemaSQLite.
const SchemaUpgradeSQLite = `alter table borgo_jobs add column history text not null default '';
` + schemaUpgradeAfter + `create table borgo_job_deps (
    job_id     integer not null,
    after_id   integer not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
`

// Schema is the borgo_jobs table, for a migration of the app's own: the app
// owns its schema, and a change to this text in a later borgo comes with a
// migration to write, in the upgrade notes. Postgres 13 or later.
const Schema = `create table borgo_jobs (
    id           bigint generated always as identity primary key,
    kind         text not null,
    key          text not null,
    payload      text not null default '',
    state        text not null default 'ready' check (state in ('ready', 'running', 'done', 'dead')),
    attempts     integer not null default 0,
    run_at       timestamptz not null default now(),
    claim        text,
    locked_until timestamptz,
    last_error   text not null default '',
    history      text not null default '',
    waiting      integer not null default 0,
    awaited      integer not null default 0,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    finished_at  timestamptz,
    unique (kind, key)
);
create index borgo_jobs_due on borgo_jobs (kind, run_at) where state = 'ready';
create index borgo_jobs_held on borgo_jobs (locked_until) where state = 'running';
create index borgo_jobs_finished on borgo_jobs (state, finished_at) where state in ('done', 'dead');
create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1;
create table borgo_job_deps (
    job_id     bigint not null,
    after_id   bigint not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
`

// SchemaSQLite is the borgo_jobs table of a SQLite queue, for a migration of
// the app's own, as Schema is for Postgres. Its times are integers:
// milliseconds since 1970, UTC. SQLite 3.35 or later.
const SchemaSQLite = `create table borgo_jobs (
    id           integer primary key autoincrement,
    kind         text not null,
    key          text not null,
    payload      text not null default '',
    state        text not null default 'ready' check (state in ('ready', 'running', 'done', 'dead')),
    attempts     integer not null default 0,
    run_at       integer not null default (cast((julianday('now') - 2440587.5) * 86400000 as integer)),
    claim        text,
    locked_until integer,
    last_error   text not null default '',
    history      text not null default '',
    waiting      integer not null default 0,
    awaited      integer not null default 0,
    created_at   integer not null default (cast((julianday('now') - 2440587.5) * 86400000 as integer)),
    updated_at   integer not null default (cast((julianday('now') - 2440587.5) * 86400000 as integer)),
    finished_at  integer,
    unique (kind, key)
);
create index borgo_jobs_due on borgo_jobs (kind, run_at) where state = 'ready';
create index borgo_jobs_held on borgo_jobs (locked_until) where state = 'running';
create index borgo_jobs_finished on borgo_jobs (state, finished_at) where state in ('done', 'dead');
create index borgo_jobs_waiting on borgo_jobs (id) where waiting = 1;
create table borgo_job_deps (
    job_id     integer not null,
    after_id   integer not null,
    run_anyway integer not null default 0,
    primary key (job_id, after_id)
);
create index borgo_job_deps_after on borgo_job_deps (after_id);
`

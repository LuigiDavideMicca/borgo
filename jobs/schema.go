package jobs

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
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now(),
    finished_at  timestamptz,
    unique (kind, key)
);
create index borgo_jobs_due on borgo_jobs (kind, run_at) where state = 'ready';
create index borgo_jobs_held on borgo_jobs (locked_until) where state = 'running';
create index borgo_jobs_finished on borgo_jobs (state, finished_at) where state in ('done', 'dead');
`

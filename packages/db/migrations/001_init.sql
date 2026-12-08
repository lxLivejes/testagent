create table agents (
  id         text primary key,
  name       text not null,
  config     jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_agents_created_at on agents (created_at);
create index idx_agents_name on agents (name);

create table runs (
  id          text primary key,
  type        text not null,
  status      text not null default 'queued',
  note        text not null default '',
  agent_id    text references agents (id) on delete set null,
  repeat      integer not null default 1,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz,
  error       text,
  summary     jsonb,
  constraint runs_status_check check (
    status in ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted')
  )
);

create index idx_runs_created_at on runs (created_at desc);
create index idx_runs_type on runs (type);
create index idx_runs_status on runs (status);

create table cases (
  suite      text not null,
  id         text not null,
  sort_order integer not null default 0,
  record     jsonb not null,
  updated_at timestamptz default now(),
  primary key (suite, id)
);

create index idx_cases_suite on cases (suite, sort_order);

create table baselines (
  type       text primary key,
  run_id     text not null references runs (id) on delete cascade,
  record     jsonb not null,
  created_at timestamptz not null default now()
);

create table run_results (
  run_id     text primary key references runs (id) on delete cascade,
  result     jsonb not null,
  created_at timestamptz not null default now()
);

create table run_configs (
  run_id     text primary key references runs (id) on delete cascade,
  text       text not null,
  created_at timestamptz not null default now()
);

create table run_logs (
  run_id     text primary key references runs (id) on delete cascade,
  text       text not null default '',
  updated_at timestamptz not null default now()
);

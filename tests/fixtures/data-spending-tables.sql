-- TEMPORARY (lane/data): the three data-spending tables, exactly as the redesign
-- migration and db/schema.sql create them, for test databases built before the
-- foundation commit lands. Every statement is guarded, so it is a no-op once
-- schema.sql has them. Remove this file and its uses after merging the foundation.
create table if not exists page_view_counts (
  path        text not null,
  day         date not null,
  views       integer not null default 0,
  created_at  timestamptz not null default now(),
  constraint page_view_counts_pkey primary key (path, day),
  constraint page_view_counts_path_check check (char_length(path) between 1 and 200 and path ~ '^/[a-z0-9/-]*$'),
  constraint page_view_counts_views_check check (views >= 0)
);
create index if not exists ix_page_view_counts_day on page_view_counts (day);
create table if not exists aws_cost_cache (
  month         date not null,
  service       text not null,
  amount        numeric(12,4) not null,
  currency      char(3) not null default 'USD',
  is_estimated  boolean not null default false,
  fetched_at    timestamptz not null,
  created_at    timestamptz not null default now(),
  constraint aws_cost_cache_pkey primary key (month, service),
  constraint aws_cost_cache_month_check check (extract(day from month) = 1),
  constraint aws_cost_cache_service_check check (char_length(service) between 1 and 200),
  constraint aws_cost_cache_currency_check check (currency ~ '^[A-Z]{3}$')
);
create table if not exists aws_cost_fetches (
  id            bigint generated always as identity primary key,
  attempted_at  timestamptz not null default now(),
  kind          text not null,
  outcome       text not null,
  detail        text,
  created_at    timestamptz not null default now(),
  constraint aws_cost_fetches_kind_check check (kind in ('scheduled', 'manual')),
  constraint aws_cost_fetches_outcome_check check (outcome in ('ok', 'not_connected', 'failed')),
  constraint aws_cost_fetches_detail_check check (detail is null or char_length(detail) <= 300)
);
create index if not exists ix_aws_cost_fetches_attempted_at on aws_cost_fetches (attempted_at desc);

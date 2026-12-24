-- one row per page view the browser reported
create table analytics_views (
  path text not null,
  seen_at timestamp not null default current_timestamp
);
create index analytics_views_path on analytics_views (path);

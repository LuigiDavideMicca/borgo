create table cms_entries (id integer primary key, title text not null);
create index cms_entries_title on cms_entries (title);

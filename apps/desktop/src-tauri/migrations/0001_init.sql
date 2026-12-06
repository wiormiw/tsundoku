-- The client's copy of the user's data. Rows are the JSON the API sent (or this device made);
-- the columns beside them exist only to order and look rows up.

-- What GET /sync/pull returned. seq is the server's bigint; the next pull starts after the largest.
create table facts (
    id      text primary key not null,
    seq     integer not null unique,
    goal_id text,
    type    text not null,
    json    text not null
);
create table goals (id text primary key not null, json text not null);
create table plans (goal_id text primary key not null, json text not null);
create table states (goal_id text primary key not null, json text not null);

-- Made here, not pushed yet; n keeps the order they were made in.
create table outbox (
    n    integer primary key autoincrement,
    id   text not null unique,
    json text not null
);
-- Accepted by the server (stored or duplicate) and not yet back through a pull: still shown.
create table sent (id text primary key not null, json text not null);
-- Refused by the server, kept so the user can see why.
create table rejections (
    id     text primary key not null,
    reason text not null,
    json   text not null,
    at     text not null
);

create table meta (key text primary key not null, value text not null);
create table settings (key text primary key not null, value text not null);

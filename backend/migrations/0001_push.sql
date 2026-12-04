CREATE TABLE subscriptions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    push_json TEXT NOT NULL,
    class_name TEXT NOT NULL,
    class_group TEXT NOT NULL,
    time_zone TEXT NOT NULL,
    prefs TEXT NOT NULL CHECK(json_valid(prefs)),
    created_at INTEGER NOT NULL,
    active_at INTEGER NOT NULL,
    settings_version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX subscriptions_group ON subscriptions(class_name, class_group);

CREATE TABLE deliveries (
    subscriber TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    kind TEXT NOT NULL,
    day TEXT NOT NULL,
    payload TEXT NOT NULL,
    settings_version INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    sent_at INTEGER,
    PRIMARY KEY (subscriber, event)
);
CREATE INDEX deliveries_due ON deliveries(next_at, expires_at) WHERE state = 'pending';
CREATE INDEX deliveries_expiry ON deliveries(expires_at);

CREATE TABLE schedule_state (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    days TEXT NOT NULL CHECK(json_valid(days)),
    export_url TEXT NOT NULL,
    school_day TEXT NOT NULL,
    checked_at INTEGER NOT NULL,
    revision INTEGER NOT NULL
);

CREATE TABLE throttles (
    bucket TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX throttles_expiry ON throttles(expires_at);

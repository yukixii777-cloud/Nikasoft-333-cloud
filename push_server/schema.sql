PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    push_json TEXT NOT NULL,
    class_name TEXT NOT NULL,
    class_group TEXT NOT NULL,
    time_zone TEXT NOT NULL,
    prefs_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    active_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subscriptions_group ON subscriptions(class_name, class_group);

CREATE TABLE IF NOT EXISTS deliveries (
    subscriber TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    sent_at INTEGER,
    PRIMARY KEY (subscriber, event)
);
CREATE INDEX IF NOT EXISTS deliveries_due ON deliveries(state, next_at);

CREATE TABLE IF NOT EXISTS schedule_state (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    days_json TEXT NOT NULL,
    export_url TEXT NOT NULL,
    checked_at INTEGER NOT NULL,
    revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS throttles (
    bucket TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

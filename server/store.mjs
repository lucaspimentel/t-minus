// Reminders and followed rides (stop alerts, `kind: 'ride'`) in SQLite (node:sqlite, $DATA_DIR/reminders.db): columns for what the server
// queries, the whole reminder as JSON in `body`. Writes are per row. Also the MBTA proxy's static
// copies (`mbta_cache`: routes, stops, route patterns), kept across restarts, and the pushes sent to
// each phone in the last 24 h (`push_log`, the setup's "Pending notifications"), and the iOS app's
// diagnostics per device (`app_log`, 24 h), and each phone's auto-bell schedules (`auto_bells`: one
// per trip, polled at `next_at`).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function openStore(dir) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'reminders.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL,
      next_poll_at INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reminders_due ON reminders (next_poll_at);
    CREATE INDEX IF NOT EXISTS reminders_endpoint ON reminders (endpoint);
    CREATE TABLE IF NOT EXISTS mbta_cache (
      key TEXT PRIMARY KEY,
      body TEXT NOT NULL,
      last_modified TEXT,
      fetched_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mbta_cache_fetched ON mbta_cache (fetched_at);
    CREATE TABLE IF NOT EXISTS push_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT NOT NULL,
      at INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS push_log_endpoint ON push_log (endpoint, at);
    CREATE TABLE IF NOT EXISTS app_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device TEXT NOT NULL,
      at INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS app_log_device ON app_log (device, at);
    CREATE TABLE IF NOT EXISTS auto_bells (
      id TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL,
      next_at INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auto_bells_due ON auto_bells (next_at);
    CREATE INDEX IF NOT EXISTS auto_bells_endpoint ON auto_bells (endpoint);
    CREATE TABLE IF NOT EXISTS shares (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS shares_owner ON shares (owner);
    CREATE INDEX IF NOT EXISTS shares_expires ON shares (expires_at);
    CREATE TABLE IF NOT EXISTS cancelled_bells (
      id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cancelled_bells_expires ON cancelled_bells (expires_at);
  `);
  const q = {
    add: db.prepare('INSERT INTO reminders (id, endpoint, next_poll_at, body) VALUES (?, ?, ?, ?)'),
    // Never inserts, and writes only over the revision it read: a reminder deleted or changed
    // while a tick waited on the MBTA stays as the app left it.
    update: db.prepare("UPDATE reminders SET next_poll_at = ?, body = ? WHERE id = ? AND coalesce(json_extract(body, '$.rev'), 0) = ?"),
    delete: db.prepare('DELETE FROM reminders WHERE id = ?'),
    get: db.prepare('SELECT body FROM reminders WHERE id = ?'),
    due: db.prepare('SELECT body FROM reminders WHERE next_poll_at <= ? ORDER BY next_poll_at'),
    all: db.prepare('SELECT body FROM reminders ORDER BY next_poll_at'),
    count: db.prepare('SELECT count(*) AS n FROM reminders'),
    countFor: db.prepare('SELECT count(*) AS n FROM reminders WHERE endpoint = ?'),
    forEndpoint: db.prepare('SELECT body FROM reminders WHERE endpoint = ? ORDER BY next_poll_at'),
    deleteFor: db.prepare('DELETE FROM reminders WHERE endpoint = ?'),
    logAdd: db.prepare('INSERT INTO push_log (endpoint, at, body) VALUES (?, ?, ?)'),
    logPruneOld: db.prepare('DELETE FROM push_log WHERE at < ?'),
    logPruneFor: db.prepare('DELETE FROM push_log WHERE endpoint = ? AND id NOT IN (SELECT id FROM push_log WHERE endpoint = ? ORDER BY id DESC LIMIT ?)'),
    logFor: db.prepare('SELECT body FROM push_log WHERE endpoint = ? AND at >= ? ORDER BY id DESC'),
    appAdd: db.prepare('INSERT INTO app_log (device, at, body) VALUES (?, ?, ?)'),
    appPruneOld: db.prepare('DELETE FROM app_log WHERE at < ?'),
    appPruneFor: db.prepare('DELETE FROM app_log WHERE device = ? AND id NOT IN (SELECT id FROM app_log WHERE device = ? ORDER BY id DESC LIMIT ?)'),
    appFor: db.prepare('SELECT body FROM app_log WHERE device = ? AND at >= ? ORDER BY id DESC'),
    autoAdd: db.prepare('INSERT INTO auto_bells (id, endpoint, next_at, body) VALUES (?, ?, ?, ?)'),
    autoUpdate: db.prepare('UPDATE auto_bells SET next_at = ?, body = ? WHERE id = ?'),
    autoDeleteFor: db.prepare('DELETE FROM auto_bells WHERE endpoint = ?'),
    autoFor: db.prepare('SELECT body FROM auto_bells WHERE endpoint = ?'),
    autoDue: db.prepare('SELECT body FROM auto_bells WHERE next_at <= ? ORDER BY next_at'),
    shareAdd: db.prepare('INSERT INTO shares (id, owner, expires_at, body) VALUES (?, ?, ?, ?)'),
    // Never inserts: a share pruned while a request waited stays gone.
    shareUpdate: db.prepare('UPDATE shares SET expires_at = ?, body = ? WHERE id = ?'),
    shareGet: db.prepare('SELECT body FROM shares WHERE id = ?'),
    sharesFor: db.prepare('SELECT body FROM shares WHERE owner = ?'),
    sharesForRide: db.prepare("SELECT body FROM shares WHERE json_extract(body, '$.state.rideId') = ?"),
    sharePrune: db.prepare('DELETE FROM shares WHERE expires_at < ?'),
    shareCount: db.prepare('SELECT count(*) AS n FROM shares WHERE expires_at > ?'),
    cancelledAdd: db.prepare('INSERT OR REPLACE INTO cancelled_bells (id, expires_at) VALUES (?, ?)'),
    cancelledGet: db.prepare('SELECT 1 FROM cancelled_bells WHERE id = ? AND expires_at > ?'),
    cancelledPrune: db.prepare('DELETE FROM cancelled_bells WHERE expires_at <= ?'),
    cacheGet: db.prepare('SELECT body, last_modified, fetched_at FROM mbta_cache WHERE key = ?'),
    cachePut: db.prepare('INSERT OR REPLACE INTO mbta_cache (key, body, last_modified, fetched_at) VALUES (?, ?, ?, ?)'),
    cacheTouch: db.prepare('UPDATE mbta_cache SET fetched_at = ? WHERE key = ?'),
    // The newest rows within `max` rows and `maxChars` of JSON text (a revalidation moves fetched_at).
    cachePrune: db.prepare(`DELETE FROM mbta_cache WHERE key IN (SELECT key FROM (SELECT key,
      ROW_NUMBER() OVER w AS n, SUM(length(body)) OVER w AS total FROM mbta_cache WINDOW w AS (ORDER BY fetched_at DESC, key))
      WHERE n > ? OR total > ?)`),
  };
  const parse = rows => rows.map(r => JSON.parse(r.body));
  return {
    add: r => { q.add.run(r.id, r.subscription.endpoint, r.nextPollAt, JSON.stringify(r)); },
    update: r => {
      const rev = r.rev ?? 0;
      const ok = q.update.run(r.nextPollAt, JSON.stringify({ ...r, rev: rev + 1 }), r.id, rev).changes > 0;
      if (ok) r.rev = rev + 1;
      return ok;
    },
    delete: id => q.delete.run(id).changes > 0,
    get: id => parse([q.get.get(id)].filter(Boolean))[0] ?? null,
    due: t => parse(q.due.all(t)),
    all: () => parse(q.all.all()),
    count: () => q.count.get().n,
    countFor: endpoint => q.countFor.get(endpoint).n,
    forEndpoint: endpoint => parse(q.forEndpoint.all(endpoint)),
    deleteFor: endpoint => Number(q.deleteFor.run(endpoint).changes),
    // The sent-push log (the debug screen's "Sent"): entries older than `since` go (all phones),
    // and each phone keeps its newest `max`.
    logPush: (endpoint, entry, since, max) => {
      q.logAdd.run(endpoint, entry.at, JSON.stringify(entry));
      q.logPruneOld.run(since);
      q.logPruneFor.run(endpoint, endpoint, max);
    },
    logFor: (endpoint, since) => parse(q.logFor.all(endpoint, since)),
    // The iOS app's diagnostics, the same way per device.
    logApp: (device, entry, since, max) => {
      q.appAdd.run(device, entry.at, JSON.stringify(entry));
      q.appPruneOld.run(since);
      q.appPruneFor.run(device, device, max);
    },
    appLogFor: (device, since) => parse(q.appFor.all(device, since)),
    // Auto-bell schedules: a phone's whole set is replaced at once (`replaceAutoBells`); `nextAt`
    // null (nothing scheduled) is kept as never due.
    replaceAutoBells: (endpoint, list) => {
      db.exec('BEGIN');
      try {
        q.autoDeleteFor.run(endpoint);
        for (const a of list) q.autoAdd.run(a.id, endpoint, a.nextAt ?? Number.MAX_SAFE_INTEGER, JSON.stringify(a));
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    updateAutoBell: a => { q.autoUpdate.run(a.nextAt ?? Number.MAX_SAFE_INTEGER, JSON.stringify(a), a.id); },
    autoBellsFor: endpoint => parse(q.autoFor.all(endpoint)),
    dueAutoBells: t => parse(q.autoDue.all(t)),
    // Shared rides (DESIGN.md "Share my ride"): `owner` is the hash of the sharing device's secret;
    // rows are kept until `expiresAt` (the end plus 24 h).
    shareAdd: x => { q.shareAdd.run(x.id, x.owner, x.expiresAt, JSON.stringify(x)); },
    shareUpdate: x => { q.shareUpdate.run(x.expiresAt, JSON.stringify(x), x.id); },
    shareGet: id => parse([q.shareGet.get(id)].filter(Boolean))[0] ?? null,
    sharesFor: owner => parse(q.sharesFor.all(owner)),
    sharesForRide: rideId => parse(q.sharesForRide.all(rideId)),
    sharePrune: t => Number(q.sharePrune.run(t).changes),
    shareCount: after => q.shareCount.get(after).n,
    // Belled rides known cancelled, by reminder id, until `expiresAt` (the end of the service day).
    cancelledAdd: (id, expiresAt) => { q.cancelledAdd.run(id, expiresAt); },
    cancelledGet: (id, t) => q.cancelledGet.get(id, t) != null,
    cancelledPrune: t => Number(q.cancelledPrune.run(t).changes),
    // { text, lastModified, at } or null.
    cacheGet: key => {
      const r = q.cacheGet.get(key);
      return r ? { text: r.body, lastModified: r.last_modified, at: r.fetched_at } : null;
    },
    cachePut: (key, e) => { q.cachePut.run(key, e.text, e.lastModified ?? null, e.at); },
    cacheTouch: (key, at) => { q.cacheTouch.run(at, key); },
    cachePrune: (max, maxChars = Number.MAX_SAFE_INTEGER) => q.cachePrune.run(max, maxChars).changes,
    close: () => db.close(),
  };
}

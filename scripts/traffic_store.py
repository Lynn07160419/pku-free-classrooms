"""Durable, private visit totals, independent of nginx log retention."""

import json
import os
import sqlite3
from datetime import date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

TZ = ZoneInfo('Asia/Shanghai')


class TrafficStore:
    def __init__(self, path, history_factory, now, snapshots=()):
        self.path = Path(path)
        self.history_factory = history_factory
        self.now = now.astimezone(TZ)
        self.snapshots = snapshots

    def __enter__(self):
        self.db = sqlite3.connect(self.path, timeout=30)
        os.chmod(self.path, 0o600)
        try:
            self.db.execute('BEGIN IMMEDIATE')
            version = self.db.execute('PRAGMA user_version').fetchone()[0]
            if version == 0:
                # Do not silently turn a different or incomplete DB into a new counter.
                if self.db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchone():
                    raise ValueError('Unrecognized traffic database')
                for statement in (
                    'CREATE TABLE meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)',
                    'CREATE TABLE sources (key TEXT PRIMARY KEY, first_seen TEXT NOT NULL)',
                    'CREATE TABLE openings (key TEXT PRIMARY KEY, day TEXT NOT NULL, happened TEXT NOT NULL, count INTEGER NOT NULL CHECK(count > 0))',
                    'CREATE INDEX opening_days ON openings(day)',
                    'CREATE TABLE baselines (day TEXT PRIMARY KEY, until TEXT NOT NULL, count INTEGER NOT NULL CHECK(count >= 0))',
                ):
                    self.db.execute(statement)
                history = self.history_factory()
                self.db.executemany('INSERT INTO meta VALUES (?, ?)', [
                    ('key', history['key']),
                    ('started_at', self.now.isoformat(timespec='seconds')),
                    ('lower_bound', json.dumps(bool(history['first_seen']))),
                ])
                self.save_sources(history)
                for snapshot in self.snapshots:
                    self.import_snapshot(snapshot)
                self.db.execute('PRAGMA user_version=1')
            elif version != 1:
                raise ValueError('Unsupported traffic database version')
            return self
        except BaseException:
            self.db.rollback()
            self.db.close()
            raise

    def __exit__(self, kind, value, traceback):
        try:
            if kind is None:
                self.db.commit()
            else:
                self.db.rollback()
        finally:
            self.db.close()

    def import_snapshot(self, snapshot):
        """Import a historical prefix once, without adding it to matching log events."""
        if not snapshot:
            return
        cutoff = datetime.fromisoformat(snapshot['as_of'])
        if cutoff.tzinfo is None or cutoff > self.now:
            raise ValueError('Invalid historical statistics cutoff')
        cutoff = cutoff.astimezone(TZ)
        for day, row in snapshot['days'].items():
            parsed = date.fromisoformat(day)
            count = row.get('openings')
            if count is None:
                count = row['home'] + row['timetable']
            if type(count) is not int or count < 0 or parsed > cutoff.date():
                raise ValueError('Invalid historical opening count')
            end = min(cutoff, datetime.combine(parsed + timedelta(days=1), time(), TZ))
            until = end.isoformat(timespec='seconds')
            old = self.db.execute('SELECT until, count FROM baselines WHERE day=?', (day,)).fetchone()
            if old and ((until > old[0] and count < old[1]) or (until < old[0] and count > old[1])):
                raise ValueError('Conflicting historical opening counts')
            if not old or until > old[0] or (until == old[0] and count > old[1]):
                self.db.execute('INSERT OR REPLACE INTO baselines VALUES (?, ?, ?)', (day, until, count))
        self.db.execute("UPDATE meta SET value='true' WHERE name='lower_bound'")

    def history(self):
        key = self.db.execute("SELECT value FROM meta WHERE name='key'").fetchone()
        if not key:
            raise ValueError('Missing traffic identity key')
        first_seen = dict(self.db.execute('SELECT key, first_seen FROM sources'))
        return {'version': 1, 'key': key[0], 'first_seen': first_seen,
                'since': min(first_seen.values(), default=None)}

    def save_sources(self, history):
        self.db.executemany(
            'INSERT INTO sources VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET first_seen=min(sources.first_seen, excluded.first_seen)',
            history['first_seen'].items(),
        )

    def save_openings(self, events):
        self.db.executemany(
            'INSERT INTO openings VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET count=max(openings.count, excluded.count)',
            ((key, event['day'], event['happened'], event['count']) for key, event in events.items()),
        )

    def totals(self):
        baselines = dict(self.db.execute('SELECT day, count FROM baselines'))
        days = {day: count for day, count in baselines.items()}
        for day, before, after in self.db.execute('''
            SELECT o.day,
              SUM(CASE WHEN o.happened < b.until THEN o.count ELSE 0 END),
              SUM(CASE WHEN b.until IS NULL OR o.happened >= b.until THEN o.count ELSE 0 END)
            FROM openings o LEFT JOIN baselines b ON b.day=o.day GROUP BY o.day
        '''):
            days[day] = max(baselines.get(day, 0), before) + after
        meta = dict(self.db.execute('SELECT name, value FROM meta'))
        sources, source_since = self.db.execute('SELECT count(*), min(first_seen) FROM sources').fetchone()
        return {'openings': sum(days.values()), 'sources': sources,
                'openings_lower_bound': json.loads(meta['lower_bound']),
                'opening_history_since': min(days, default=None),
                'source_history_since': source_since, 'recording_started_at': meta['started_at']}

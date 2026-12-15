"""Online SQLite backup; a copy of the .db alone can lose WAL transactions."""
import argparse
import os
import sqlite3
import tempfile
from datetime import datetime, timezone
from pathlib import Path


def backup(database, directory, keep=7, *, prefix='personal'):
    database, directory = Path(database).resolve(), Path(directory).resolve()
    if not database.is_file():
        raise ValueError('Database does not exist')
    if prefix not in ('personal', 'traffic', 'feedback'):
        raise ValueError('Invalid backup prefix')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(directory, 0o700)
    target = directory / (prefix + '-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ') + '.sqlite3')
    fd, temporary = tempfile.mkstemp(prefix='.' + prefix + '-', suffix='.tmp', dir=directory)
    os.close(fd)
    try:
        with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as source:
            with sqlite3.connect(temporary) as destination:
                source.backup(destination, pages=256)
                if destination.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                    raise ValueError('Backup integrity check failed')
        os.chmod(temporary, 0o600)
        os.replace(temporary, target)
        for old in sorted(directory.glob(prefix + '-*.sqlite3'), reverse=True)[keep:]:
            old.unlink()
        return target
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--database', default='/var/lib/pku-classrooms/personal.sqlite3')
    parser.add_argument('--directory', default='/var/backups/pku-classrooms-personal')
    args = parser.parse_args()
    print('Personal database backup saved:', backup(args.database, args.directory))
    traffic = Path(args.database).with_name('admin-statistics.sqlite3')
    if traffic.is_file():
        print('Traffic statistics backup saved:', backup(traffic, args.directory, prefix='traffic'))
    feedback = Path(args.database).with_name('feedback.sqlite3')
    if feedback.is_file():
        print('Feedback backup saved:', backup(feedback, args.directory, prefix='feedback'))

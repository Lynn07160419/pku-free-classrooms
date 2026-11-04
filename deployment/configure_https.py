"""Prepare the known info-hub nginx server safely; no changes on import."""
import argparse
import os
from pathlib import Path
import re
import shutil
import tempfile

CHALLENGE = '/.well-known/acme-challenge/'
LOCATION = '''    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files $uri =404;
    }
'''
TOKEN = re.compile(r'''\s+|\#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s{};\#'"\\]+|[{};]''')


def tokens(text):
    result, pos = [], 0
    for match in TOKEN.finditer(text):
        if match.start() != pos:
            raise ValueError('Unsupported nginx syntax; inspect the file manually.')
        pos = match.end()
        value = match.group()
        if not value.isspace() and not value.startswith('#'):
            result.append((value.strip('\"\''), match.start(), match.end()))
    if pos != len(text):
        raise ValueError('Unsupported nginx syntax.')
    return result


def parse(text):
    items = tokens(text)
    index = 0

    def scope(nested=False):
        nonlocal index
        nodes, words = [], []
        while index < len(items):
            word, start, end = items[index]
            index += 1
            if word == '}':
                if not nested or words:
                    raise ValueError('Unbalanced nginx configuration.')
                return nodes
            if word == '{':
                if not words:
                    raise ValueError('Missing block name.')
                nodes.append((words, scope(True), end))
                words = []
            elif word == ';':
                nodes.append((words, None, end))
                words = []
            else:
                words.append(word)
        if nested or words:
            raise ValueError('Incomplete nginx configuration.')
        return nodes

    return scope()


def prepare(text):
    servers = [node for node in parse(text) if node[0] == ['server']]
    matches = []
    for server in servers:
        directives = [node[0] for node in server[1] if node[1] is None]
        if any(d[:1] == ['server_name'] and '39.96.206.228' in d[1:] for d in directives):
            matches.append((server, directives))
    if len(matches) != 1:
        raise ValueError('Expected exactly one server block for 39.96.206.228.')
    server, directives = matches[0]
    listeners = [d[1] for d in directives if d[:1] == ['listen'] and len(d) > 1]
    if not listeners or any(p not in ('80', '[::]:80', '0.0.0.0:80', '39.96.206.228:80') for p in listeners):
        raise ValueError('info-hub must be the known HTTP port-80 server.')
    if any(d and d[0] in ('return', 'rewrite', 'include') for d in directives):
        raise ValueError('Inspect server-level redirects/includes before installing the challenge location.')
    locations = [node for node in server[1] if node[0][:1] == ['location'] and any(CHALLENGE in w for w in node[0])]
    if locations:
        expected = parse('server {\n' + LOCATION + '}')[0][1][0]
        def shape(node):
            return node[0], None if node[1] is None else [shape(child) for child in node[1]]
        if len(locations) != 1 or shape(locations[0]) != shape(expected):
            raise ValueError('An existing ACME location differs; inspect it instead of overwriting.')
        return text
    # No other text changes, including unrelated server blocks, comments and proxy headers.
    return text[:server[2]] + '\n' + LOCATION + text[server[2]:]


def write_atomic(path, content):
    path = Path(path)
    stat = path.stat()
    fd, temp = tempfile.mkstemp(prefix='.' + path.name + '.', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temp, stat.st_mode & 0o777)
        if os.geteuid() == 0:
            os.chown(temp, stat.st_uid, stat.st_gid)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('config')
    parser.add_argument('--backup-dir')
    args = parser.parse_args()
    path = Path(args.config).resolve(strict=True)
    old = path.read_text()
    new = prepare(old)
    if args.backup_dir:
        backup = Path(args.backup_dir)
        backup.mkdir(parents=True, exist_ok=True)
        target = backup / 'info-hub.original'
        if target.exists():
            raise SystemExit('Backup already exists; use a new backup directory.')
        shutil.copy2(path, target)
        (backup / 'info-hub.path').write_text(str(path))
        if new != old:
            write_atomic(path, new)
        print('ACME location ready; backup:', target)
    else:
        print('info-hub preflight passed (read-only).')

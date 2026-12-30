"""Lightweight checks for changes to reviewed public sources, separate from classroom collection."""
import hashlib
import http.client
import json
import os
import re
import ssl
import tempfile
import urllib.request
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from exam_schedule import ROOT, SCHEDULE, VERSION

MAX_SIZE = 4 * 1024 * 1024
INDEXES = {
    '教务部考试通知': 'https://dean.pku.edu.cn/web/notice.php?type=6',
    '马院教学管理': 'https://marxism.pku.edu.cn/szkjx/qxszkjx/jxgl/index.htm',
    '马院通知': 'https://marxism.pku.edu.cn/tzgg/index.htm',
    '信息科学技术学院': 'https://eecs.pku.edu.cn/tzgg/jwtz.htm',
    '外国语学院': 'https://sfl.pku.edu.cn/jxgl/bks/tz/index.htm',
}


class PublicText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.text, self.documents, self.links = [], [], []
        self.ignore, self.anchor = False, None

    def handle_starttag(self, tag, attrs):
        if tag in ('style', 'script'):
            self.ignore = True
        if tag == 'a':
            href = dict(attrs).get('href') or ''
            self.anchor = (href, [])
            if re.search(r'\.(?:pdf|xlsx?)(?:$|\?)', href, re.I):
                self.documents.append(href)

    def handle_endtag(self, tag):
        if tag in ('style', 'script'):
            self.ignore = False
        if tag == 'a' and self.anchor:
            url, parts = self.anchor
            label = ''.join(parts)
            if re.search('期末|考试安排|考场|考试教室|考试周|统考', label):
                self.links.append((label, url))
            self.anchor = None

    def handle_data(self, data):
        if not self.ignore:
            text = ''.join(data.split())
            self.text.append(text)
            if self.anchor:
                self.anchor[1].append(text)


def signature(raw, kind):
    if kind in ('xlsx', 'pdf'):
        if not raw.startswith(b'PK' if kind == 'xlsx' else b'%PDF-'):
            raise ValueError('Unexpected attachment')
        return hashlib.sha256(raw).hexdigest()
    page = PublicText()
    try:
        page.feed(raw.decode('utf-8'))
    except UnicodeDecodeError:
        page.feed(raw.decode('gb18030'))
    text = ''.join(page.text)
    if len(text) < 80 or re.search('统一身份认证|访问受限|验证码验证', text[:100]):
        raise ValueError('Notice not readable')
    if kind == 'index':
        content = sorted(set(page.links))
    elif kind == 'attachments':
        if not page.documents:
            raise ValueError('Missing attachments')
        content = sorted(set(page.documents))
    else:
        content = text
    return hashlib.sha256(json.dumps(content, ensure_ascii=False).encode()).hexdigest()


def sources():
    for source in SCHEDULE['sources']:
        # The BBS attachment was reviewed in person. The timer only reads public notices.
        if not source.get('monitor', True):
            continue
        name = source['name']
        yield name, source['notice'], 'attachments' if source['files'] else 'article'
        for url in source['files']:
            yield name, url, url.rsplit('.', 1)[1]
    for name, url in INDEXES.items():
        yield name, url, 'index'


def check_origin(url):
    parsed = urlsplit(url)
    if parsed.scheme != 'https' or not (parsed.hostname or '').endswith('.pku.edu.cn'):
        raise ValueError('Only public PKU notices')


class CampusRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_origin(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch(url):
    # Only request reviewed URLs. Never follow a link found in a document.
    check_origin(url)
    handlers = [CampusRedirect]
    chain = ROOT / 'config/exam-intermediates.pem'
    if urlsplit(url).hostname in {'www.sis.pku.edu.cn', 'www.law.pku.edu.cn'} and chain.is_file():
        # These hosts only send the leaf. Supply the missing public intermediates
        # but require a complete chain to a trusted root in the system store.
        context = ssl.create_default_context()
        context.verify_flags &= ~getattr(ssl, 'VERIFY_X509_PARTIAL_CHAIN', 0)
        context.load_verify_locations(cafile=str(chain))
        handlers.append(urllib.request.HTTPSHandler(context=context))
    opener = urllib.request.build_opener(*handlers)
    with opener.open(url, timeout=7) as response:
        raw = response.read(MAX_SIZE + 1)
    if len(raw) > MAX_SIZE:
        raise ValueError('Attachment too large')
    return raw


def check(expected, reader=fetch):
    changed, failed, names = set(), set(), set()
    for name, url, kind in sources():
        names.add(name)
        try:
            actual = signature(reader(url), kind)
        except (OSError, ValueError, EOFError, http.client.HTTPException):
            failed.add(name)
            continue
        if actual != expected.get(url):
            changed.add(name)
    return {'version': VERSION, 'count': len(names), 'changed': sorted(changed), 'failed': sorted(failed)}


def main():
    now = datetime.now(ZoneInfo('Asia/Shanghai'))
    if now.date().isoformat() > SCHEDULE['end']:
        return
    hashes = json.loads((ROOT / 'config/exam_source_hashes.json').read_text())
    report = {**check(hashes), 'checked': now.strftime('%m/%d %H:%M')}
    output = Path(os.environ.get('EXAM_STATUS_DIR', '/var/lib/pku-classrooms')) / 'exam-source-status.json'
    with tempfile.NamedTemporaryFile('w', dir=output.parent, delete=False) as tmp:
        json.dump(report, tmp, ensure_ascii=False)
    os.replace(tmp.name, output)
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    main()

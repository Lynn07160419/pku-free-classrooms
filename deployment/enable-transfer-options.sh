python3 - <<'PY'
from pathlib import Path
import os, shutil, tempfile

root = Path(os.environ.get('PKU_SITE_DIR', '/opt/pku-classrooms/site/dist'))
names = ['app.mjs', 'engine.mjs', 'index.html']
original = {name: (root / name).read_text() for name in names}
updated = dict(original)

def replace(name, old, new):
    text = updated[name]
    if new in text:
        return
    if old in text:
        if text.count(old) != 1:
            raise SystemExit('文件版本不匹配，未修改：' + name)
        updated[name] = text.replace(old, new, 1)
    elif new not in text:
        raise SystemExit('文件版本不匹配，未修改：' + name)

replace('engine.mjs',
    'if(rooms.some(r=>covers(r,start,end)))return [];const groups=new Map();for(const room of rooms){if(!room.windows.length)continue;',
    'const groups=new Map();for(const room of rooms){if(!room.windows.length||covers(room,start,end))continue;')
replace('app.mjs', 'const plans=o.end!==null&&!available.length?planTransfers', 'const plans=o.end!==null?planTransfers')
replace('app.mjs', "$('plans').innerHTML=plans.map", "$('plans').innerHTML=(plans.length?'<h2 class=\"range-note\">换教室方案</h2>':'')+plans.map")
if "$('transfer-link').hidden=!plans.length;" not in updated['app.mjs']:
    replace('app.mjs', "$('result-title').textContent=", "$('transfer-link').hidden=!plans.length;$('transfer-link').textContent=`换教室方案 · ${plans.length}`;\n$('result-title').textContent=")
replace('app.mjs', "$('results').innerHTML='';$('plans').innerHTML='';", "$('transfer-link').hidden=true;$('results').innerHTML='';$('plans').innerHTML='';")
replace('app.mjs', '请在手机 Firefox 打开北大门户，点击“同步课表”。', '手机：在 Via 的北大课表页点“同步课表”；电脑：在 Chrome 采集扩展中点“立即同步”，并开启“自动上传服务器”。')
if 'id="transfer-link"' not in updated['index.html']:
    replace('index.html', '<p id="sync-status" role="status" hidden></p>', '<p id="sync-status" role="status" hidden></p><a id="transfer-link" class="text-button" href="#plans" hidden>换教室方案</a>')
plans = '<section id="plans" aria-live="polite"></section>'
html = updated['index.html']
if html.count(plans) != 1 or '</section>\n<details' not in html:
    raise SystemExit('页面结构不匹配，未修改。')
if html.index(plans) < html.index('<section id="results"'):
    updated['index.html'] = html.replace(plans, '').replace('</section>\n<details', '</section>' + plans + '\n<details', 1)

if original == updated:
    print('已经启用同时显示，无需重复修改。')
else:
    backup = Path(tempfile.mkdtemp(prefix='pku-transfer-backup-', dir=root.parent))
    for name in names:
        shutil.copy2(root / name, backup / name)
    def write(name, text):
        target = root / name
        stat = target.stat()
        fd, temporary = tempfile.mkstemp(prefix='.transfer-', dir=root)
        try:
            with os.fdopen(fd, 'w') as stream:
                stream.write(text)
            os.chmod(temporary, stat.st_mode & 0o777)
            if os.geteuid() == 0:
                os.chown(temporary, stat.st_uid, stat.st_gid)
            os.replace(temporary, target)
        finally:
            Path(temporary).unlink(missing_ok=True)
    try:
        for name in ['index.html', 'engine.mjs', 'app.mjs']:
            write(name, updated[name])
    except BaseException:
        for name in names:
            write(name, original[name])
        raise
    print('已启用同时显示常规与换教室方案，并更新同步提示。')
    print('备份：', backup)
    print('请刷新网页，无需重启服务。')
PY

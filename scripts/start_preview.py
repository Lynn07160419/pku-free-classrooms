"""Start a detached local preview, or reuse the running preview for this project."""
import json
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
URL = 'http://127.0.0.1:8791'


def healthy():
    try:
        with urlopen(URL + '/api/data', timeout=2) as response:
            data = json.load(response)
            return isinstance(data.get('snapshot', {}).get('queries'), list)
    except Exception:
        return False


def main():
    if not healthy():
        runtime = ROOT / '.runtime'
        runtime.mkdir(exist_ok=True)
        log_path = runtime / 'preview.log'
        candidates = [ROOT / '.venv/bin/python', runtime / 'personal-venv/bin/python', Path(sys.executable)]
        executable = next((p for p in candidates if p.exists() and subprocess.run(
            [str(p), '-c', 'import argon2, dateutil'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0), None)
        if executable is None:
            raise SystemExit('请先安装个人课表依赖：python3 -m venv .venv && .venv/bin/pip install -r deployment/requirements.txt')
        with log_path.open('ab') as log:
            process = subprocess.Popen(
                [str(executable), str(ROOT / 'scripts/serve.py'), '--port', '8791'],
                cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                start_new_session=True,
            )
        for _ in range(30):
            if process.poll() is not None:
                raise SystemExit(f'预览启动失败，请查看日志：{log_path}')
            if healthy():
                break
            time.sleep(0.2)
        else:
            process.terminate()
            raise SystemExit(f'预览尚未就绪，请查看日志：{log_path}')
    print(f'本地预览已就绪：{URL}', flush=True)
    if '--open' in sys.argv:
        subprocess.run(['open', URL], check=True)


if __name__ == '__main__':
    main()

"""Exercise the installer's real curl invocation during a simulated nginx reload."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import threading
import unittest


@unittest.skipUnless(shutil.which('curl') and shutil.which('bash'), 'requires curl and bash')
class ReloadProbeTests(unittest.TestCase):
    def test_temporary_404_is_retried_and_body_remains_exact(self):
        class Handler(BaseHTTPRequestHandler):
            calls = 0

            def do_GET(self):
                Handler.calls += 1
                ready = Handler.calls >= 3
                body = b'reload-ready' if ready else b'old-route'
                self.send_response(200 if ready else 404)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        source = Path(__file__).with_name('install-https.sh').read_text()
        probe = next(line.strip() for line in source.splitlines() if line.strip().startswith('BODY=$(curl '))
        command = f'host=127.0.0.1:{server.server_port}\nIP=127.0.0.1\nNONCE=reload-ready\n' + probe + '\nprintf "%s" "$BODY"'
        try:
            result = subprocess.run(['bash', '-e', '-c', command], capture_output=True, text=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout, 'reload-ready')
            self.assertEqual(Handler.calls, 3)
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == '__main__':
    unittest.main()

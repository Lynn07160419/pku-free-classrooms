import unittest
from pathlib import Path
import subprocess
import sys
import tempfile
from configure_https import prepare, LOCATION

ORIGINAL = '''server {
    listen 80;
    listen [::]:80;
    server_name 39.96.206.228;
    location = /welcome.html { root /var/www/html; }
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
'''


class NginxPreparationTests(unittest.TestCase):
    def test_preserves_every_byte_except_inserted_location_and_is_idempotent(self):
        new = prepare(ORIGINAL)
        self.assertEqual(new.replace('\n' + LOCATION, '', 1), ORIGINAL)
        self.assertEqual(prepare(new), new)

    def test_other_servers_and_quoted_braces_are_preserved(self):
        before = 'server { listen 8080; server_name other; return 200 "{hello}"; }\n'
        after = '\n# closing brace } in comment\nserver { listen 8081; server_name other; }'
        self.assertEqual(prepare(before + ORIGINAL + after), before + prepare(ORIGINAL) + after)

    def test_server_level_redirect_or_include_requires_review(self):
        for directive in ('return 301 https://$host$request_uri;', 'rewrite ^ /other;', 'include other.conf;'):
            with self.subTest(directive=directive), self.assertRaises(ValueError):
                prepare(ORIGINAL.replace('listen 80;', 'listen 80; ' + directive))

    def test_never_overwrites_conflicting_acme_configuration(self):
        with self.assertRaises(ValueError):
            prepare(prepare(ORIGINAL).replace('/var/www/letsencrypt', '/another/project'))

    def test_ambiguous_missing_or_wrong_port_rejected(self):
        for text in (ORIGINAL + ORIGINAL, ORIGINAL.replace('39.96.206.228', 'example.com'),
                     ORIGINAL.replace('listen 80;', 'listen 443 ssl;'), ORIGINAL[:-3]):
            with self.subTest(text=text), self.assertRaises(ValueError):
                prepare(text)

    def test_cli_backs_up_real_file_and_preserves_enabled_symlink(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            actual = root / 'available'
            actual.write_text(ORIGINAL)
            enabled = root / 'enabled'
            enabled.symlink_to(actual)
            backup = root / 'backup'
            command = [sys.executable, str(Path(__file__).with_name('configure_https.py')),
                       str(enabled), '--backup-dir', str(backup)]
            subprocess.run(command, check=True, capture_output=True)
            self.assertTrue(enabled.is_symlink())
            self.assertEqual(actual.read_text(), prepare(ORIGINAL))
            self.assertEqual((backup / 'info-hub.original').read_text(), ORIGINAL)
            self.assertEqual((backup / 'info-hub.path').read_text(), str(actual.resolve()))
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertEqual((backup / 'info-hub.original').read_text(), ORIGINAL)

    def test_cli_preflight_never_writes(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'config'
            path.write_text(ORIGINAL)
            subprocess.run([sys.executable, str(Path(__file__).with_name('configure_https.py')),
                            str(path)], check=True, capture_output=True)
            self.assertEqual(path.read_text(), ORIGINAL)


if __name__ == '__main__':
    unittest.main()

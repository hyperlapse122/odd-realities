import hashlib
import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import warnings
import zipfile
from pathlib import Path

import http.server
import ssl

TOOL_PATH = Path(__file__).resolve().parents[1] / 'fetch_firmware.py'
G2_VERSION = '2.5.0.14'
R1_VERSION = '2.5.0.0005'

def sha256(data):
    return hashlib.sha256(data).hexdigest()


def make_zip(entries):
    buffer = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', UserWarning)
        with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as zf:
            for name, data in entries:
                zf.writestr(name, data)
    return buffer.getvalue()


class LocalFirmwareServer:
    def __init__(self, cert_path, key_path):
        self.files = {}
        self.requests = []
        self.delay = 0.0
        self._lock = threading.Lock()
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                with outer._lock:
                    outer.requests.append(self.path)
                if outer.delay:
                    time.sleep(outer.delay)
                body = outer.files.get(self.path)
                if body is None:
                    self.send_error(404, 'not found')
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except BrokenPipeError:
                    pass

            def log_message(self, format, *args):
                pass

        self.httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(certfile=str(cert_path), keyfile=str(key_path))
        self.httpd.socket = context.wrap_socket(self.httpd.socket, server_side=True)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        port = self.httpd.server_address[1]
        self.base_url = f'https://127.0.0.1:{port}'

    def clear(self):
        with self._lock:
            self.files.clear()
            self.requests.clear()
            self.delay = 0.0

    def request_count(self):
        with self._lock:
            return len(self.requests)

    def shutdown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)


class FetchFirmwareTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._cert_tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls._cert_tmp.cleanup)
        cls._cert_dir = Path(cls._cert_tmp.name)
        cls.ca_path = cls._cert_dir / 'cert.pem'
        key_path = cls._cert_dir / 'key.pem'
        subprocess.run(
            ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
             '-keyout', str(key_path), '-out', str(cls.ca_path), '-days', '1',
             '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
        )
        cls.server = LocalFirmwareServer(cls.ca_path, key_path)
        cls.addClassCleanup(cls.server.shutdown)

    def setUp(self):
        self.server.clear()
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.meta = self.tmp / 'metadata'
        self.meta.mkdir()
        self.cache = self.tmp / 'cache'

    def tearDown(self):
        self._tmp.cleanup()

    def run_tool(self, *args, env=None, timeout=30):
        proc_env = os.environ.copy()
        proc_env.pop('EVEN_FIRMWARE_CACHE', None)
        proc_env['SSL_CERT_FILE'] = str(self.ca_path)
        if env:
            proc_env.update(env)
        return subprocess.run(
            [sys.executable, str(TOOL_PATH), *[str(arg) for arg in args]],
            capture_output=True, text=True, env=proc_env, timeout=timeout,
        )

    def write_g2_metadata(self, data, *, version=G2_VERSION, path='/g2.bin',
                          url=None, size=None, sha256_value=None):
        metadata = {
            'device': 'Even Realities G2',
            'version': version,
            'sourceUrl': url if url is not None else self.server.base_url + path,
            'sourceSize': len(data) if size is None else size,
            'sourceSha256': sha256(data) if sha256_value is None else sha256_value,
        }
        target = self.meta / f'g2-{version}.metadata.json'
        target.write_text(json.dumps(metadata), encoding='utf-8')
        return target

    def write_r1_metadata(self, bin_data, dat_data, *, version=R1_VERSION,
                          entries=None, zip_data=None, path='/r1.zip', url=None,
                          source_size=None, source_sha256=None,
                          bin_size=None, bin_sha256=None,
                          dat_size=None, dat_sha256=None,
                          names=('application.bin', 'application.dat')):
        if zip_data is None:
            if entries is None:
                entries = [(names[0], bin_data), (names[1], dat_data)]
            zip_data = make_zip(entries)
        metadata = {
            'device': 'Even Realities R1',
            'version': version,
            'sourceUrl': url if url is not None else self.server.base_url + path,
            'sourceSize': len(zip_data) if source_size is None else source_size,
            'sourceSha256': sha256(zip_data) if source_sha256 is None else source_sha256,
            'application': {
                'binFile': names[0],
                'binSize': len(bin_data) if bin_size is None else bin_size,
                'binSha256': sha256(bin_data) if bin_sha256 is None else bin_sha256,
                'datFile': names[1],
                'datSize': len(dat_data) if dat_size is None else dat_size,
                'datSha256': sha256(dat_data) if dat_sha256 is None else dat_sha256,
            },
        }
        target = self.meta / f'r1-{version}.metadata.json'
        target.write_text(json.dumps(metadata), encoding='utf-8')
        return target, zip_data

    def assert_no_temp_leftovers(self, device_parent):
        if not device_parent.exists():
            return
        leftovers = [p.name for p in device_parent.iterdir() if p.name.startswith('.')]
        self.assertEqual(leftovers, [], f'temporary files left in {device_parent}')

    def test_explicit_version_keeps_default_and_rejects_mismatch(self):
        old_data, new_data = b'old firmware', b'new firmware'
        self.server.files['/g2.bin'] = old_data
        self.server.files['/new.bin'] = new_data
        self.write_g2_metadata(old_data)
        path = self.write_g2_metadata(new_data, version='2.5.1.12', path='/new.bin')
        versions = self.meta / 'versions'
        versions.mkdir()
        path = path.rename(versions / path.name)

        default = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                                '--metadata-dir', self.meta, '--json')
        self.assertEqual(default.returncode, 0, default.stderr)
        self.assertEqual(json.loads(default.stdout)['devices'][0]['version'], G2_VERSION)
        selected = self.run_tool('ensure', '--device', 'g2', '--version', '2.5.1.12',
                                 '--cache-dir', self.cache, '--metadata-dir', self.meta, '--json')
        self.assertEqual(selected.returncode, 0, selected.stderr)
        self.assertEqual((self.cache / 'g2' / '2.5.1.12' / 'bundle.bin').read_bytes(), new_data)
        mismatch = json.loads(path.read_text())
        mismatch['version'] = '2.5.0.14'
        path.write_text(json.dumps(mismatch))
        rejected = self.run_tool('check', '--device', 'g2', '--version', '2.5.1.12',
                                 '--cache-dir', self.cache, '--metadata-dir', self.meta)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn('metadata version does not match selected version', rejected.stderr)

    def test_r1_explicit_new_version_preserves_previous_default(self):
        old_bin, old_dat = b'previous application', b'previous init'
        new_bin, new_dat = b'new application', b'new init'
        _, old_zip = self.write_r1_metadata(old_bin, old_dat)
        path, new_zip = self.write_r1_metadata(new_bin, new_dat, version='2.5.1.0007', path='/new-r1.zip')
        versions = self.meta / 'versions'
        versions.mkdir()
        path.rename(versions / path.name)
        self.server.files['/r1.zip'] = old_zip
        self.server.files['/new-r1.zip'] = new_zip
        default = self.run_tool('ensure', '--device', 'r1', '--cache-dir', self.cache,
                                '--metadata-dir', self.meta, '--json')
        self.assertEqual(default.returncode, 0, default.stderr)
        self.assertEqual(json.loads(default.stdout)['devices'][0]['version'], R1_VERSION)
        selected = self.run_tool('ensure', '--device', 'r1', '--version', '2.5.1.0007',
                                 '--cache-dir', self.cache, '--metadata-dir', self.meta, '--json')
        self.assertEqual(selected.returncode, 0, selected.stderr)
        root = self.cache / 'r1' / '2.5.1.0007'
        self.assertEqual((root / 'application.bin').read_bytes(), new_bin)
        self.assertEqual((root / 'application.dat').read_bytes(), new_dat)
        (root / 'application.bin').write_bytes(b'altered')
        corrupted = self.run_tool('check', '--device', 'r1', '--version', '2.5.1.0007',
                                  '--cache-dir', self.cache, '--metadata-dir', self.meta)
        self.assertNotEqual(corrupted.returncode, 0)
        self.assertIn('cache invalid', corrupted.stderr)
        self.assertEqual((self.cache / 'r1' / R1_VERSION / 'application.bin').read_bytes(), old_bin)

    def test_g2_download_verify_cache_and_idempotent(self):
        data = b'fabricated g2 bundle bytes'
        self.server.files['/g2.bin'] = data
        self.write_g2_metadata(data)

        proc = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        payload = json.loads(proc.stdout)
        self.assertTrue(payload['ok'])
        self.assertEqual(payload['command'], 'ensure')
        self.assertEqual(payload['cacheDir'], str(self.cache.resolve()))
        device = payload['devices'][0]
        self.assertEqual(device['device'], 'g2')
        self.assertEqual(device['version'], G2_VERSION)
        self.assertEqual(device['status'], 'downloaded')
        target = self.cache / 'g2' / G2_VERSION
        self.assertEqual(device['directory'], str(target.resolve()))
        self.assertTrue(Path(device['directory']).is_absolute())
        self.assertEqual([p.name for p in target.iterdir()], ['bundle.bin'])
        self.assertEqual((target / 'bundle.bin').read_bytes(), data)
        file_info = device['files'][0]
        self.assertEqual(file_info['path'], str((target / 'bundle.bin').resolve()))
        self.assertEqual(file_info['size'], len(data))
        self.assertEqual(file_info['sha256'], sha256(data))
        self.assertEqual(self.server.request_count(), 1)

        again = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                              '--metadata-dir', self.meta, '--json')
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(json.loads(again.stdout)['devices'][0]['status'], 'cached')
        self.assertEqual(self.server.request_count(), 1)

        check = self.run_tool('check', '--device', 'g2', '--cache-dir', self.cache,
                              '--metadata-dir', self.meta, '--json')
        self.assertEqual(check.returncode, 0, check.stderr)
        check_payload = json.loads(check.stdout)
        self.assertEqual(check_payload['devices'][0]['status'], 'cached')
        self.assertEqual(check_payload['devices'][0]['files'][0]['path'], file_info['path'])
        self.assertEqual(self.server.request_count(), 1)

    def test_r1_download_extracts_only_required_members(self):
        bin_data = b'fabricated r1 application bin'
        dat_data = b'fabricated r1 application dat'
        zip_data = make_zip([
            ('application.bin', bin_data),
            ('application.dat', dat_data),
            ('unrelated.txt', b'must not be extracted'),
        ])
        self.server.files['/r1.zip'] = zip_data
        self.write_r1_metadata(bin_data, dat_data, zip_data=zip_data)

        proc = self.run_tool('ensure', '--device', 'r1', '--cache-dir', self.cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        payload = json.loads(proc.stdout)
        device = payload['devices'][0]
        self.assertEqual(device['device'], 'r1')
        self.assertEqual(device['version'], R1_VERSION)
        self.assertEqual(device['status'], 'downloaded')
        target = self.cache / 'r1' / R1_VERSION
        self.assertEqual(device['directory'], str(target.resolve()))
        self.assertEqual(sorted(p.name for p in target.iterdir()),
                         ['application.bin', 'application.dat'])
        self.assertEqual((target / 'application.bin').read_bytes(), bin_data)
        self.assertEqual((target / 'application.dat').read_bytes(), dat_data)
        files = {item['name']: item for item in device['files']}
        self.assertEqual(files['application.bin']['path'],
                         str((target / 'application.bin').resolve()))
        self.assertEqual(files['application.bin']['size'], len(bin_data))
        self.assertEqual(files['application.bin']['sha256'], sha256(bin_data))
        self.assertEqual(files['application.dat']['path'],
                         str((target / 'application.dat').resolve()))
        self.assertEqual(files['application.dat']['size'], len(dat_data))
        self.assertEqual(files['application.dat']['sha256'], sha256(dat_data))
        self.assertEqual(self.server.request_count(), 1)

        check = self.run_tool('check', '--device', 'r1', '--cache-dir', self.cache,
                              '--metadata-dir', self.meta, '--json')
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertEqual(json.loads(check.stdout)['devices'][0]['status'], 'cached')
        self.assertEqual(self.server.request_count(), 1)

    def test_all_devices(self):
        g2_data = b'fabricated all g2 bundle'
        bin_data = b'fabricated all r1 bin'
        dat_data = b'fabricated all r1 dat'
        self.server.files['/g2.bin'] = g2_data
        self.write_g2_metadata(g2_data)
        _, zip_data = self.write_r1_metadata(bin_data, dat_data)
        self.server.files['/r1.zip'] = zip_data

        proc = self.run_tool('ensure', '--device', 'all', '--cache-dir', self.cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        payload = json.loads(proc.stdout)
        self.assertEqual([d['device'] for d in payload['devices']], ['g2', 'r1'])
        self.assertEqual([d['status'] for d in payload['devices']],
                         ['downloaded', 'downloaded'])
        self.assertEqual((self.cache / 'g2' / G2_VERSION / 'bundle.bin').read_bytes(), g2_data)
        self.assertEqual(
            (self.cache / 'r1' / R1_VERSION / 'application.bin').read_bytes(), bin_data)
        self.assertEqual(
            (self.cache / 'r1' / R1_VERSION / 'application.dat').read_bytes(), dat_data)
        self.assertEqual(self.server.request_count(), 2)

    def test_cache_root_defaults_and_overrides(self):
        data = b'fabricated default cache bundle'
        self.server.files['/g2.bin'] = data
        self.write_g2_metadata(data)

        home = self.tmp / 'home'
        home.mkdir()
        proc = self.run_tool('ensure', '--device', 'g2', '--metadata-dir', self.meta,
                             '--json', env={'HOME': str(home)})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        default_cache = home / '.cache' / 'odd-realities' / 'firmware'
        payload = json.loads(proc.stdout)
        self.assertEqual(payload['cacheDir'], str(default_cache.resolve()))
        self.assertTrue((default_cache / 'g2' / G2_VERSION / 'bundle.bin').is_file())

        env_cache = self.tmp / 'env-cache'
        self.cache = self.tmp / 'cli-cache'
        proc = self.run_tool('ensure', '--device', 'g2', '--metadata-dir', self.meta,
                             '--json', env={'EVEN_FIRMWARE_CACHE': str(env_cache)})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(json.loads(proc.stdout)['cacheDir'], str(env_cache.resolve()))
        self.assertTrue((env_cache / 'g2' / G2_VERSION / 'bundle.bin').is_file())

        proc = self.run_tool('ensure', '--device', 'g2', '--metadata-dir', self.meta,
                             '--cache-dir', self.cache, '--json',
                             env={'EVEN_FIRMWARE_CACHE': str(self.tmp / 'ignored-env')})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(json.loads(proc.stdout)['cacheDir'], str(self.cache.resolve()))
        self.assertTrue((self.cache / 'g2' / G2_VERSION / 'bundle.bin').is_file())
        self.assertFalse((self.tmp / 'ignored-env').exists())

    def test_offline_hit_and_miss_and_ordinary_check(self):
        data = b'fabricated offline bundle'
        self.server.files['/g2.bin'] = data
        self.write_g2_metadata(data)

        proc = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        requests_after_download = self.server.request_count()
        self.assertEqual(requests_after_download, 1)

        for command in ('ensure', 'check'):
            with self.subTest(command=command):
                proc = self.run_tool(command, '--device', 'g2', '--cache-dir', self.cache,
                                     '--metadata-dir', self.meta, '--offline', '--json')
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertEqual(json.loads(proc.stdout)['devices'][0]['status'], 'cached')
                self.assertEqual(self.server.request_count(), requests_after_download)

        empty_cache = self.tmp / 'empty-cache'
        for command in ('ensure', 'check'):
            with self.subTest(command=command, cache='miss'):
                proc = self.run_tool(command, '--device', 'g2', '--cache-dir', empty_cache,
                                     '--metadata-dir', self.meta, '--offline', '--json')
                self.assertNotEqual(proc.returncode, 0)
                payload = json.loads(proc.stdout)
                self.assertFalse(payload['ok'])
                self.assertIn('cache miss', payload['error'])
                if command == 'ensure':
                    self.assertIn('offline', payload['error'])
                self.assertEqual(self.server.request_count(), requests_after_download)
                self.assertFalse((empty_cache / 'g2' / G2_VERSION).exists())

        proc = self.run_tool('check', '--device', 'g2', '--cache-dir', empty_cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertNotEqual(proc.returncode, 0)
        payload = json.loads(proc.stdout)
        self.assertFalse(payload['ok'])
        self.assertIn('cache miss', payload['error'])
        self.assertEqual(self.server.request_count(), requests_after_download)
        self.assertFalse((empty_cache / 'g2' / G2_VERSION).exists())

        proc = self.run_tool('check', '--device', 'g2', '--cache-dir', empty_cache,
                             '--metadata-dir', self.meta)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn('cache miss', proc.stderr)
        self.assertEqual(self.server.request_count(), requests_after_download)

    def test_corrupted_cache_is_rejected_and_repaired(self):
        data = b'fabricated cache validation bundle'
        self.server.files['/g2.bin'] = data
        self.write_g2_metadata(data)
        proc = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        cached = self.cache / 'g2' / G2_VERSION / 'bundle.bin'
        corrupted = bytearray(data)
        corrupted[0] ^= 0xFF
        cached.write_bytes(bytes(corrupted))
        self.assertEqual(len(cached.read_bytes()), len(data))

        check = self.run_tool('check', '--device', 'g2', '--cache-dir', self.cache,
                              '--metadata-dir', self.meta, '--json')
        self.assertNotEqual(check.returncode, 0)
        payload = json.loads(check.stdout)
        self.assertFalse(payload['ok'])
        self.assertIn('SHA-256 mismatch', payload['error'])
        requests_before = self.server.request_count()

        offline = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                                '--metadata-dir', self.meta, '--offline', '--json')
        self.assertNotEqual(offline.returncode, 0)
        self.assertIn('cache invalid', json.loads(offline.stdout)['error'])
        self.assertEqual(self.server.request_count(), requests_before)

        repair = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                               '--metadata-dir', self.meta, '--json')
        self.assertEqual(repair.returncode, 0, repair.stderr)
        self.assertEqual(json.loads(repair.stdout)['devices'][0]['status'], 'downloaded')
        self.assertEqual(cached.read_bytes(), data)
        self.assertEqual(self.server.request_count(), requests_before + 1)

    def test_source_hash_and_size_mismatch(self):
        data = b'fabricated source mismatch bundle'
        cases = [
            ('hash', {'sha256_value': '0' * 64}, 'source SHA-256 mismatch'),
            ('oversized', {'size': len(data) - 1}, 'source size mismatch'),
            ('truncated', {'size': len(data) + 1}, 'source size mismatch'),
        ]
        for name, kwargs, expected_error in cases:
            with self.subTest(case=name):
                self.server.files['/g2.bin'] = data
                cache = self.tmp / f'cache-{name}'
                self.write_g2_metadata(data, **kwargs)
                proc = self.run_tool('ensure', '--device', 'g2', '--cache-dir', cache,
                                     '--metadata-dir', self.meta, '--json')
                self.assertNotEqual(proc.returncode, 0)
                payload = json.loads(proc.stdout)
                self.assertFalse(payload['ok'])
                self.assertIn(expected_error, payload['error'])
                self.assertFalse((cache / 'g2' / G2_VERSION).exists())
                self.assert_no_temp_leftovers(cache / 'g2')

        bin_data = b'fabricated r1 bin'
        dat_data = b'fabricated r1 dat'
        self.server.files['/r1.zip'] = make_zip([
            ('application.bin', bin_data),
            ('application.dat', dat_data),
        ])
        self.write_r1_metadata(bin_data, dat_data, source_sha256='f' * 64)
        cache = self.tmp / 'cache-r1-zip-hash'
        proc = self.run_tool('ensure', '--device', 'r1', '--cache-dir', cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn('source SHA-256 mismatch', json.loads(proc.stdout)['error'])
        self.assertFalse((cache / 'r1' / R1_VERSION).exists())
        self.assert_no_temp_leftovers(cache / 'r1')

    def test_r1_extracted_hash_and_size_mismatch(self):
        bin_data = b'fabricated extracted bin'
        dat_data = b'fabricated extracted dat'
        cases = [
            ('bin-hash', {'bin_sha256': 'a' * 64}, 'application.bin SHA-256 mismatch'),
            ('dat-size', {'dat_size': len(dat_data) + 1}, 'application.dat size mismatch'),
        ]
        for name, kwargs, expected_error in cases:
            with self.subTest(case=name):
                zip_data = make_zip([
                    ('application.bin', bin_data),
                    ('application.dat', dat_data),
                ])
                self.server.files['/r1.zip'] = zip_data
                self.write_r1_metadata(bin_data, dat_data, zip_data=zip_data, **kwargs)
                cache = self.tmp / f'cache-{name}'
                proc = self.run_tool('ensure', '--device', 'r1', '--cache-dir', cache,
                                     '--metadata-dir', self.meta, '--json')
                self.assertNotEqual(proc.returncode, 0)
                payload = json.loads(proc.stdout)
                self.assertFalse(payload['ok'])
                self.assertIn(expected_error, payload['error'])
                self.assertFalse((cache / 'r1' / R1_VERSION).exists())
                self.assert_no_temp_leftovers(cache / 'r1')

    def test_unsafe_zip_members_rejected(self):
        bin_data = b'fabricated unsafe bin'
        dat_data = b'fabricated unsafe dat'
        symlink = zipfile.ZipInfo('application.bin')
        symlink.create_system = 3
        symlink.external_attr = (stat.S_IFLNK | 0o777) << 16
        cases = [
            ('traversal', [
                ('application.bin', bin_data),
                ('application.dat', dat_data),
                ('../escape.bin', b'evil'),
            ]),
            ('absolute', [
                ('application.bin', bin_data),
                ('application.dat', dat_data),
                ('/escape.bin', b'evil'),
            ]),
            ('backslash', [
                ('application.bin', bin_data),
                ('application.dat', dat_data),
                ('..\\escape.bin', b'evil'),
            ]),
            ('symlink', [
                (symlink, b'/etc/passwd'),
                ('application.dat', dat_data),
            ]),
            ('duplicate', [
                ('application.bin', bin_data),
                ('application.bin', bin_data),
                ('application.dat', dat_data),
            ]),
        ]
        for name, entries in cases:
            with self.subTest(case=name):
                zip_data = make_zip(entries)
                self.server.files['/r1.zip'] = zip_data
                self.write_r1_metadata(bin_data, dat_data, zip_data=zip_data)
                cache = self.tmp / f'cache-{name}'
                proc = self.run_tool('ensure', '--device', 'r1', '--cache-dir', cache,
                                     '--metadata-dir', self.meta, '--json')
                self.assertNotEqual(proc.returncode, 0)
                payload = json.loads(proc.stdout)
                self.assertFalse(payload['ok'])
                self.assertFalse((cache / 'r1' / R1_VERSION).exists())
                self.assertFalse((self.tmp / 'escape.bin').exists())
                self.assert_no_temp_leftovers(cache / 'r1')

    def test_existing_cache_preserved_on_failure(self):
        g2_original = b'fabricated original g2 bundle'
        self.server.files['/g2.bin'] = g2_original
        self.write_g2_metadata(g2_original)
        proc = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        g2_path = self.cache / 'g2' / G2_VERSION / 'bundle.bin'
        self.assertEqual(g2_path.read_bytes(), g2_original)

        new_data = b'fabricated replacement g2 bundle'
        self.server.files['/g2.bin'] = new_data
        self.write_g2_metadata(new_data, sha256_value='1' * 64)
        failed = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                               '--metadata-dir', self.meta, '--json')
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn('source SHA-256 mismatch', json.loads(failed.stdout)['error'])
        self.assertEqual(g2_path.read_bytes(), g2_original)
        self.assert_no_temp_leftovers(self.cache / 'g2')

        r1_cache = self.tmp / 'cache-r1'
        bin_original = b'fabricated original r1 bin'
        dat_original = b'fabricated original r1 dat'
        original_zip = make_zip([
            ('application.bin', bin_original),
            ('application.dat', dat_original),
        ])
        self.server.files['/r1.zip'] = original_zip
        self.write_r1_metadata(bin_original, dat_original, zip_data=original_zip)
        proc = self.run_tool('ensure', '--device', 'r1', '--cache-dir', r1_cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        r1_target = r1_cache / 'r1' / R1_VERSION
        self.assertEqual((r1_target / 'application.bin').read_bytes(), bin_original)
        self.assertEqual((r1_target / 'application.dat').read_bytes(), dat_original)

        bin_new = b'fabricated bad replacement bin'
        dat_new = b'fabricated bad replacement dat'
        new_zip = make_zip([
            ('application.bin', bin_new),
            ('application.dat', dat_new),
        ])
        self.server.files['/r1.zip'] = new_zip
        self.write_r1_metadata(bin_new, dat_new, zip_data=new_zip,
                               bin_sha256='2' * 64)
        failed = self.run_tool('ensure', '--device', 'r1', '--cache-dir', r1_cache,
                               '--metadata-dir', self.meta, '--json')
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn('application.bin SHA-256 mismatch',
                      json.loads(failed.stdout)['error'])
        self.assertEqual(sorted(p.name for p in r1_target.iterdir()),
                         ['application.bin', 'application.dat'])
        self.assertEqual((r1_target / 'application.bin').read_bytes(), bin_original)
        self.assertEqual((r1_target / 'application.dat').read_bytes(), dat_original)
        self.assert_no_temp_leftovers(r1_cache / 'r1')

    def test_concurrent_writers_serialized(self):
        data = b'fabricated concurrent g2 bundle'
        self.server.files['/g2.bin'] = data
        self.write_g2_metadata(data)
        self.server.delay = 1.0
        env = os.environ.copy()
        env.pop('EVEN_FIRMWARE_CACHE', None)
        env['SSL_CERT_FILE'] = str(self.ca_path)
        command = [
            sys.executable, str(TOOL_PATH), 'ensure', '--device', 'g2',
            '--cache-dir', str(self.cache), '--metadata-dir', str(self.meta), '--json',
        ]
        first = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 text=True, env=env)
        second = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, env=env)
        out_first, err_first = first.communicate(timeout=30)
        out_second, err_second = second.communicate(timeout=30)
        self.assertEqual((first.returncode, second.returncode), (0, 0),
                         (err_first, err_second))
        statuses = sorted(
            json.loads(out)['devices'][0]['status'] for out in (out_first, out_second))
        self.assertEqual(statuses, ['cached', 'downloaded'])
        self.assertEqual(self.server.request_count(), 1)
        self.assertEqual(
            (self.cache / 'g2' / G2_VERSION / 'bundle.bin').read_bytes(), data)
        self.assert_no_temp_leftovers(self.cache / 'g2')

    def test_non_https_url_rejected_before_network(self):
        data = b'fabricated http bundle'
        self.server.files['/g2.bin'] = data
        self.write_g2_metadata(data, url=self.server.base_url.replace('https://', 'http://') + '/g2.bin')
        proc = self.run_tool('ensure', '--device', 'g2', '--cache-dir', self.cache,
                             '--metadata-dir', self.meta, '--json')
        self.assertNotEqual(proc.returncode, 0)
        payload = json.loads(proc.stdout)
        self.assertFalse(payload['ok'])
        self.assertIn('non-HTTPS URL', payload['error'])
        self.assertEqual(self.server.request_count(), 0)
        self.assertFalse((self.cache / 'g2' / G2_VERSION).exists())


if __name__ == '__main__':
    unittest.main()

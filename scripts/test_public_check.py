import importlib.util
import unittest
import io
import json
import contextlib
import subprocess
import tempfile
import zipfile
from pathlib import Path

spec = importlib.util.spec_from_file_location('public_check', Path(__file__).with_name('public-check.py'))
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class PublicCheckTest(unittest.TestCase):
    def test_renamed_schema_catalog(self):
        data = json.dumps({'enums': {}, 'messages': {str(i): ['x' * 200] for i in range(362)}})
        self.assertIn('large schema catalog requiring provenance review', checker.inspect('data.txt', data.encode()))

    def test_binary_signature_detected_when_renamed(self):
        self.assertIn('executable binary signature', checker.inspect('payload.txt', b'\x7fELF' + b'payload'))

    def test_forbidden_firmware_name_detected(self):
        self.assertTrue(checker.inspect('firmware/update.bin', b'data'))

    def test_decompiled_text_detected(self):
        self.assertTrue(checker.inspect('analysis/ghidra/library_decompiled.txt', b'data'))

    def test_private_key_detected_without_disclosing_it(self):
        self.assertIn('possible credential', checker.inspect('test.txt', b'-----BEGIN ' + b'PRIVATE KEY-----'))

    def test_renamed_application_archive_detected(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, 'w') as archive:
            archive.writestr('AndroidManifest.xml', 'manifest')
            archive.writestr('classes.dex', 'bytecode')
        self.assertIn('Android application archive signature', checker.inspect('payload.txt', data.getvalue()))

    def test_provider_token_detected(self):
        token = b'gl' + b'pat-' + b'A' * 20
        self.assertIn('possible credential', checker.inspect('config.txt', token))

    def test_renamed_mach_o_detected(self):
        self.assertIn('executable binary signature', checker.inspect('data.txt', b'\xce\xfa\xed\xfe'))

    def test_history_scans_reachable_deleted_blobs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def git(*args, data=None):
                return subprocess.check_output(['git', *args], cwd=root, input=data).strip()
            git('init', '-q')
            blob = git('hash-object', '-w', '--stdin', data=b'\x7fELFpayload')
            tree = git('mktree', data=b'100644 blob ' + blob + b'\tpayload.txt\n')
            commit = b'tree ' + tree + (b'\nauthor Test <test@example.invalid> 1 +0000'
                      b'\ncommitter Test <test@example.invalid> 1 +0000\n\nfixture\n')
            oid = git('hash-object', '-t', 'commit', '-w', '--stdin', data=commit)
            git('update-ref', 'refs/heads/main', oid.decode())
            original_root = checker.ROOT
            checker.ROOT = root
            try:
                with contextlib.redirect_stdout(io.StringIO()) as output:
                    self.assertGreater(checker.history(), 0)
                self.assertIn('payload.txt', output.getvalue())
            finally:
                checker.ROOT = original_root

    def test_previous_binary_is_allowed_only_in_history_at_its_original_path(self):
        import hashlib
        from unittest.mock import patch

        data = b'previous\0'
        with patch.dict(checker.HISTORICAL, {'old.jar': {hashlib.sha256(data).hexdigest()}}):
            self.assertFalse(checker.inspect('old.jar', data, historical=True))
            self.assertIn('unreviewed binary content', checker.inspect('old.jar', data))
            self.assertIn('unreviewed binary content', checker.inspect('other.jar', data, historical=True))

    def test_binary_inventory_is_bound_to_content_and_path(self):
        path = next(iter(checker.BASELINE))
        self.assertIn('unreviewed binary content', checker.inspect(path, b'changed\0'))
        self.assertTrue(checker.inspect('unknown.txt', b'firmware\0'))

    def test_normal_source_passes(self):
        self.assertEqual([], checker.inspect('src/example.ts', b'export const value = 1;'))


if __name__ == '__main__':
    unittest.main()

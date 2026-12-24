import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('inspect_r1', Path(__file__).resolve().parents[1] / 'inspect_r1.py')
inspector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inspector)


class InventoryTest(unittest.TestCase):
    def test_multiple_components_are_reported_without_assuming_trust(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'renamed'
            with zipfile.ZipFile(path, 'w') as archive:
                manifest = {}
                for name in ['application', 'softdevice', 'bootloader']:
                    manifest[name] = {'bin_file': name + '.bin', 'dat_file': name + '.dat'}
                    archive.writestr(name + '.bin', b'image')
                    archive.writestr(name + '.dat', b'init')
                archive.writestr('manifest.json', json.dumps({'manifest': manifest}))
            with patch.object(inspector, 'inspect_application', return_value={}) as check:
                report = inspector.inspect(path)
            check.assert_called_once_with(b'image', b'init')
            self.assertEqual(set(report['components']), set(manifest))
            for info in report['components'].values():
                self.assertEqual(info['bin'], inspector.fingerprint(b'image'))
                self.assertEqual(info['dat'], inspector.fingerprint(b'init'))
            self.assertFalse(report['signatureVerified'])
            self.assertFalse(report['deviceIdentityVerified'])

    def test_unlisted_member_fails(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'update'
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('manifest.json', json.dumps({'manifest': {
                    'application': {'bin_file': 'a', 'dat_file': 'b'}}}))
                for name in ['a', 'b', 'extra']:
                    archive.writestr(name, b'payload')
            with self.assertRaisesRegex(ValueError, 'unexpected'):
                inspector.inspect(path)

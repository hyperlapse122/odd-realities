import io
import json
import runpy
import tarfile
import tempfile
import unittest
from pathlib import Path

check = runpy.run_path(str(Path(__file__).with_name('check-pack.py')))['check']


class ArchiveTest(unittest.TestCase):
    def test_rejects_unexpected_files_and_disguised_executables(self):
        for path, data in [('private/config.json', b'{}'), ('dist/demo.js', b'\x7fELF')]:
            with self.subTest(path=path), tempfile.TemporaryDirectory() as folder:
                archive = Path(folder) / 'package.tgz'
                manifest = json.dumps({'name': '@hyperlapse122/odd-realities-protocol'}).encode()
                with tarfile.open(archive, 'w:gz') as tar:
                    for name, content in [('package.json', manifest), (path, data)]:
                        item = tarfile.TarInfo('package/' + name)
                        item.size = len(content)
                        tar.addfile(item, io.BytesIO(content))
                with self.assertRaisesRegex(ValueError, path):
                    check(archive)

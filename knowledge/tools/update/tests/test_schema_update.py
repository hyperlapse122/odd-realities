import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class SchemaUpdateTest(unittest.TestCase):
    def test_detects_synthetic_wire_changes(self):
        tool = Path(__file__).resolve().parents[1] / 'schema_diff.py'
        with tempfile.TemporaryDirectory() as folder:
            old, new, enums, updated = [Path(folder) / name for name in ('old', 'new', 'enums', 'updated')]
            old.write_text('[{"class":"Probe","fields":[{"tag":1,"type":"int","name":"id"}]}]')
            new.write_text(old.read_text())
            enums.write_text('{"Status":{"0":"ready"}}')
            updated.write_text(enums.read_text())
            command = [sys.executable, tool, old, new, '--old-enums', enums,
                       '--new-enums', updated, '--json', '--fail-on-diff']
            initial = subprocess.run(command, check=True, capture_output=True)
            self.assertFalse(json.loads(initial.stdout)['changed'])
            new.write_text(old.read_text().replace('"int"', '"bytes"'))
            updated.write_text('{"Status":{"0":"ready","1":"busy"}}')
            result = subprocess.run(command, capture_output=True)
            self.assertEqual(result.returncode, 1)
            changes = json.loads(result.stdout)
            self.assertTrue(changes['messages'])
            self.assertTrue(changes['enums'])

import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "scripts"))
import compatibility


class CompatibilityTest(unittest.TestCase):
    def test_inventory_and_invalid_inputs(self):
        path = ROOT / "knowledge/compatibility.json"
        self.assertEqual(compatibility.validate(path), [])
        baseline = json.loads(path.read_text())
        cases = []
        missing = json.loads(json.dumps(baseline))
        missing['records'] = [r for r in missing['records'] if r['component'] != 'sdk-react-native']
        cases.append(missing)
        mismatch = json.loads(json.dumps(baseline))
        next(r for r in mismatch['records'] if r['component'] == 'g2-firmware')['version'] = '0.0'
        cases.append(mismatch)
        duplicate = json.loads(json.dumps(baseline))
        duplicate["records"].append(duplicate["records"][0])
        cases.append(duplicate)
        outside = json.loads(json.dumps(baseline))
        outside["records"][0]["evidence"] = "../../etc/passwd"
        cases.append(outside)
        malformed = json.loads(json.dumps(baseline))
        malformed["records"][0]["status"] = []
        cases.append(malformed)
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / "inventory.json"
            for value in cases:
                fixture.write_text(json.dumps(value))
                self.assertTrue(compatibility.validate(fixture))


if __name__ == "__main__":
    unittest.main()

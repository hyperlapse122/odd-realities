import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'audit_proto_coverage.py'
spec = importlib.util.spec_from_file_location('audit_proto_coverage', SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class AuditProtoCoverageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.rel = 'even_connect/g2/proto/generated/sample.pb.dart'
        path = self.root / 'asm' / self.rel
        path.parent.mkdir(parents=True)
        path.write_text('''class Sample extends GeneratedMessage {
  static BuilderInfo _i() {
    //     0x1: bl #0x2 ; [package:protobuf/builder_info.dart] BuilderInfo::aOS
  }
}
''')
        self.row = {'class': 'Sample', 'file': self.rel, 'fields': [
            {'meth': 'aOS', 'name': 'text', 'tag': 1, 'type': 'string'}]}
        self.write_schema()

    def write_schema(self):
        (self.root / 'proto_schema_raw.json').write_text(json.dumps([self.row]))

    def test_accepts_matching_registration(self):
        report = module.audit(self.root)
        self.assertEqual(report['classes'], 1)
        self.assertEqual(report['field_registrations'], 1)
        self.assertEqual(report['issues'], [])

    def test_rejects_omitted_or_unresolved_fields(self):
        self.row['fields'] = []
        self.write_schema()
        self.assertTrue(module.audit(self.root)['issues'])
        self.row['fields'] = [{'meth': 'aOS', 'name': None, 'tag': 1, 'type': 'string'}]
        self.write_schema()
        self.assertTrue(module.audit(self.root)['issues'])

    def test_rejects_missing_assembly(self):
        (self.root / 'asm' / self.rel).unlink()
        with self.assertRaises(ValueError):
            module.audit(self.root)


if __name__ == '__main__':
    unittest.main()

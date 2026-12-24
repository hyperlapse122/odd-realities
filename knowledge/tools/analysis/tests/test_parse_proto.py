import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / 'parse_proto.py'


class ParseProtoTest(unittest.TestCase):
    def test_all_packages_extracts_specialized_registrations(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / 'asm/translate/proto/example.pb.dart'
            path.parent.mkdir(parents=True)
            internals = root / 'asm/protobuf/src/protobuf/internal.dart'
            internals.parent.mkdir(parents=True)
            internals.write_text('''  _ aQS(/* No info */) {
    // r16 = 2
    // r30 = "name"
    // r16 = 130
    // BuilderInfo::add
  }
''')
            path.write_text('''class Example extends GeneratedMessage {
  static BuilderInfo _i() {
    //     0x10: mov x2, #2
    //     0x14: ldr x3, [PP, #0x10] ; [pp+0x10] "count"
    //     0x18: bl #0x20 ; [package:protobuf/internal.dart] BuilderInfo::aI
    //     0x20: mov x2, #3
    //     0x24: ldr x3, [PP, #0x18] ; [pp+0x18] "ratio"
    //     0x28: bl #0x30 ; [package:protobuf/internal.dart] BuilderInfo::aD
    //     0x30: bl #0x38 ; [package:protobuf/internal.dart] BuilderInfo::aQS
  }
}
''')
            subprocess.run([sys.executable, str(SCRIPT), '--all', directory], check=True, capture_output=True)
            messages = json.loads((root / 'proto_schema_all_raw.json').read_text())
            self.assertEqual([(f['name'], f['tag'], f['type']) for f in messages[0]['fields']],
                             [('count', 2, 'int'), ('ratio', 3, 'double'), ('name', 1, 'string')])
            internals.unlink()
            subprocess.run([sys.executable, str(SCRIPT), '--all', directory], check=True, capture_output=True)
            messages = json.loads((root / 'proto_schema_all_raw.json').read_text())
            self.assertIsNone(messages[0]['fields'][2]['tag'])


if __name__ == '__main__':
    unittest.main()

import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('ci_redact', Path(__file__).with_name('ci-redact.py'))
ci_redact = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci_redact)

PAYLOAD = bytes(range(64, 104))


class RedactTest(unittest.TestCase):
    def output(self, text):
        return '\n'.join(ci_redact.redact(text.splitlines(keepends=True)))

    def test_byte_dumps_are_replaced(self):
        dumps = [
            PAYLOAD.hex(),
            PAYLOAD.hex(' '),
            str(list(PAYLOAD)),
            ', '.join(f'0x{b:02x}' for b in PAYLOAD),
            ''.join(f'\\x{b:02x}' for b in PAYLOAD),
            'QUJD' * 30,
        ]
        for dump in dumps:
            with self.subTest(dump=dump[:30]):
                result = self.output(f'left: {dump}\n')
                self.assertIn('[bytes redacted]', result)
                self.assertNotIn(dump[-30:], result)

    def test_pretty_printed_arrays_are_cut(self):
        result = self.output('left: [\n' + ''.join(f'    {b},\n' for b in PAYLOAD) + ']\n')
        self.assertIn('[bytes redacted]', result)
        self.assertNotIn(f'{PAYLOAD[-1]},', result)
        self.assertTrue(result.endswith(']'))

    def test_byte_lists_in_assertion_diffs_are_cut(self):
        result = self.output('  Uint8Array [\n' + ''.join(f'-   {b},\n+   {b + 1},\n' for b in PAYLOAD) + '  ]\n')
        self.assertIn('[bytes redacted]', result)
        self.assertNotIn(f'{PAYLOAD[-1]},', result)

    def test_binary_and_long_lines_are_bounded(self):
        result = self.output('MZ\x00\x01' + 'word ' * 500 + '\n')
        self.assertTrue(result.startswith('MZ??word'))
        self.assertTrue(result.endswith('[line truncated]'))

    def test_colors_are_dropped(self):
        self.assertEqual(self.output('\x1b[32mPASS\x1b[0m ok\r\n'), 'PASS ok')

    def test_test_results_survive(self):
        text = (
            "        PASS [  10.862s] (189/296) even-emulator-core::renode_g2 g2_firmware_answers_case_status_poll_on_uart2\n"
            "thread 'a' panicked at apps/emulator/rust/crates/even-emulator-core/tests/common/mod.rs:80:9:\n"
            "timed out after 3000ms of virtual time waiting for auth"
        )
        self.assertEqual(self.output(text + '\n'), text)


if __name__ == '__main__':
    unittest.main()

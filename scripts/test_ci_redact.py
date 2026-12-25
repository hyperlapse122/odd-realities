import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('ci_redact', Path(__file__).with_name('ci-redact.py'))
ci_redact = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci_redact)

LOG = [f'[{i}] I/fake.log SECRET line {i}' for i in range(30)]
NEXTEST = ' Nextest run ID 599e576b with nextest profile: ci\n    Starting 2 tests across 1 binary\n'
VITEST = ' RUN  v5.1.2 /repo/apps/emulator\n\n'


class RedactTest(unittest.TestCase):
    def output(self, text):
        return '\n'.join(ci_redact.redact(text.splitlines(keepends=True)))

    def panic(self, message):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory, 'io.rs')
            source.write_text('assert!(ok, "touch log missing: {uart}"); panic!("timed out after {ms}ms"); '
                'panic!("missing request in {uart:?}");')
            return self.output(NEXTEST + f"    thread 'touch' (12) panicked at {source}:91:5:\n    {message}\n")

    def test_a_panic_message_shows_only_what_the_source_wrote(self):
        self.assertIn('    timed out after', self.panic('timed out after 3000ms'))
        for message in (f'touch log missing: {LOG[0]}', f'missing request in ["{LOG[0]} tag: value"]', LOG[0]):
            with self.subTest(message=message):
                result = self.panic(message)
                self.assertIn('io.rs:91:5', result)
                self.assertNotIn('SECRET', result)

    def test_rust_failure_keeps_the_location_and_drops_the_log(self):
        log = '\n'.join(LOG)
        result = self.output(
            NEXTEST
            + '        FAIL [   0.010s] (1/2) core::renode_g2_io touch\n  stdout ───\n'
            + f'    {log}\n  stderr ───\n\n'
            + "    thread 'touch' (12) panicked at tests/renode_g2_io.rs:91:5:\n"
            + f'    touch log missing: {log}\n'
            + '    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace\n'
            + '     Summary [   0.011s] 2 tests run: 1 passed, 1 failed, 0 skipped\n'
            + 'error: test run failed\n'
        )
        self.assertNotIn('SECRET', result)
        for kept in ('(1/2) core::renode_g2_io touch', 'renode_g2_io.rs:91:5', '1 failed'):
            self.assertIn(kept, result)

    def test_rust_comparison_values_are_dropped(self):
        result = self.output(
            NEXTEST
            + "    thread 'a' (1) panicked at src/lib.rs:6:80:\n"
            + '    assertion `left == right` failed: logs differ\n'
            + f'      left: {LOG}\n     right: [1, 2, 3]\n'
        )
        self.assertNotIn('SECRET', result)
        self.assertNotIn('1, 2, 3', result)
        self.assertIn('assertion `left == right` failed', result)

    def test_vitest_failure_keeps_the_location_and_drops_the_log(self):
        listing = '\n'.join(f"-   '{line}'," for line in LOG)
        result = self.output(
            VITEST
            + 'stdout | tests/vitest/r1.test.ts > r1 > sleeps\nSECRET out\n\n'
            + ' ✓ tests/vitest/r1.test.ts > r1 > boots 12ms\n'
            + ' × tests/vitest/r1.test.ts > r1 > sleeps 3ms\n'
            + f"   → expected [ '{LOG[0]}', …(29) ] to deep equally contain StringContaining \"zz\"\n"
            + ' FAIL  tests/vitest/r1.test.ts > r1 > sleeps\n'
            + f"AssertionError: expected [ '{LOG[0]}', …(29) ] to deep equally contain x\n"
            + f'+ Received:\n[\n{listing}\n]\n ❯ tests/vitest/r1.test.ts:59:30\n'
            + '      Tests  1 failed | 1 passed (2)\n'
        )
        self.assertNotIn('SECRET', result)
        for kept in ('boots 12ms', '× tests/vitest/r1.test.ts > r1 > sleeps', 'AssertionError', 'r1.test.ts:59:30', '1 failed'):
            self.assertIn(kept, result)

    def test_every_nextest_result_survives(self):
        for status in ('PASS', 'FAIL', 'LEAK', 'FAIL + LEAK', 'TIMEOUT', 'SIGABRT', 'SLOW'):
            time = '> 60.000s' if status == 'SLOW' else '   0.219s'
            line = f'  {status} [{time}] (12/92) core::renode_g2 boots'
            with self.subTest(status=status):
                self.assertEqual(self.output(line + '\n'), line)

    def test_log_lines_that_look_like_results_are_dropped(self):
        for line in ('  Boot [1.234s] SECRET up', 'Tests  SECRET', '  Canceling due to SECRET', '  SecretStackError: up', ' ✓ tests/SECRET', 'SECRET before any start line'):
            with self.subTest(line=line):
                self.assertNotIn('SECRET', self.output(line + '\n').upper())

    def test_colors_do_not_hide_a_result(self):
        result = self.output(NEXTEST + '\x1b[32;1m        PASS\x1b[0m [   0.010s] (1/2) core::a ok\r\n')
        self.assertIn('PASS [   0.010s] (1/2) core::a ok', result)


if __name__ == '__main__':
    unittest.main()

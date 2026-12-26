"""Flag changes to the observed npm license set for human review."""
import hashlib
import json
import subprocess
from pathlib import Path

observed = {
    '(MPL-2.0 OR Apache-2.0)', 'PSF-2.0', 'CC0-1.0',
    'MIT', 'MIT AND Apache-2.0', 'ISC', 'BSD-3-Clause', 'Python-2.0',
    'Apache-2.0', 'Unlicense', 'CC-BY-4.0', '(MIT OR Apache-2.0)',
    'BlueOak-1.0.0', '0BSD', 'MPL-2.0', '(BSD-3-Clause OR GPL-2.0)',
    'BSD-2-Clause', '(MIT OR CC0-1.0)',
}
report = json.loads(subprocess.check_output(['pnpm', '-r', 'licenses', 'list', '--json']))
if not report:
    raise SystemExit('No dependency licenses found. Install the workspace first.')
for license_id, entries in sorted(report.items()):
    print(license_id, len(entries))
for entry in report.get('Unknown', []):
    # This release ships the Apache 2.0 text but omits the manifest license field.
    if (entry['name'] != '@lynx-js/react' or entry['versions'] != ['0.130.2']
            or not entry['paths'] or any(hashlib.sha256((Path(path) / 'LICENSE').read_bytes()).hexdigest()
            != 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30' for path in entry['paths'])):
        raise SystemExit(f"Review missing license for {entry['name']}")
report.pop('Unknown', None)
if unknown := set(report) - observed:
    raise SystemExit(f'Review new license expressions: {sorted(unknown)}')


cargo = json.loads(subprocess.check_output(['cargo', 'metadata', '--locked', '--format-version', '1']))
external = [p for p in cargo['packages'] if p['source']]
baseline = json.loads(Path(__file__).with_name('cargo-licenses.json').read_text())
unreviewed = [(p['name'], p['license']) for p in external if p['license'] not in baseline]
if not external or unreviewed:
    raise SystemExit(f'Check Cargo license metadata: {unreviewed}')
print(len(external), 'external Cargo package records')

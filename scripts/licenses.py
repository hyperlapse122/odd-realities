"""Flag changes to the observed npm license set for human review."""
import hashlib
import json
import subprocess
from pathlib import Path

observed = {
    'MIT', 'MIT AND Apache-2.0', 'ISC', 'BSD-3-Clause', 'Python-2.0',
    'Apache-2.0', 'Unlicense', 'CC-BY-4.0', '(MIT OR Apache-2.0)',
    'BlueOak-1.0.0', '0BSD', 'MPL-2.0', '(BSD-3-Clause OR GPL-2.0)',
    'BSD-2-Clause', '(MIT OR CC0-1.0)',
}
# Packages without license metadata, by the SHA-256 of the reviewed LICENSE file.
reviewed = {
    'expo-skills': '49c5f9c7097c9a940ff663a54c27a4c60e379df6cc2b3052df0d37a09a85df93',  # MIT
}
report = json.loads(subprocess.check_output(['pnpm', '-r', 'licenses', 'list', '--json']))
if not report:
    raise SystemExit('No dependency licenses found. Install the workspace first.')
for license_id, entries in sorted(report.items()):
    print(license_id, len(entries))
unlicensed = [
    entry['name'] for entry in report.pop('Unknown', [])
    if any(
        not (file := Path(path, 'LICENSE')).is_file()
        or hashlib.sha256(file.read_bytes()).hexdigest() != reviewed.get(entry['name'])
        for path in entry['paths']
    )
]
if unlicensed:
    raise SystemExit(f'Review packages without license metadata: {unlicensed}')
if unknown := set(report) - observed:
    raise SystemExit(f'Review new license expressions: {sorted(unknown)}')


cargo = json.loads(subprocess.check_output(['cargo', 'metadata', '--locked', '--format-version', '1']))
external = [p for p in cargo['packages'] if p['source']]
baseline = json.loads(Path(__file__).with_name('cargo-licenses.json').read_text())
unreviewed = [(p['name'], p['license']) for p in external if p['license'] not in baseline]
if not external or unreviewed:
    raise SystemExit(f'Check Cargo license metadata: {unreviewed}')
print(len(external), 'external Cargo package records')

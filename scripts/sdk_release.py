"""Read SDK package manifests and select the packages in a tagged release."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
PACKAGE_DIRS = {
    'protocol': 'packages/protocol',
    'react-native': 'packages/react-native',
    'lc3': 'packages/lc3',
    'emulator': 'apps/emulator',
}
NUMBER = r'(?:0|[1-9][0-9]*)'
PRE_TAG = r'[a-zA-Z][a-zA-Z0-9-]*'
VERSION = re.compile(rf'{NUMBER}\.{NUMBER}\.{NUMBER}(?:-(?P<tag>{PRE_TAG})\.{NUMBER})?')
IDENTIFIER = rf'(?:{NUMBER}|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)'
BATCH_TAG = re.compile(
    rf'v{NUMBER}\.{NUMBER}\.{NUMBER}'
    rf'(?:-{IDENTIFIER}(?:\.{IDENTIFIER})*)?'
    r'(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?', re.ASCII)
CALENDAR_TAG = re.compile(r'v[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}(?:[-+]|$)')


def valid_release_tag(tag):
    return BATCH_TAG.fullmatch(tag) is not None and not CALENDAR_TAG.match(tag)


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()


def package_records(revision=None):
    records = {}
    manifests = {}
    for package, directory in PACKAGE_DIRS.items():
        path = f'{directory}/package.json'
        if revision and package in ('emulator', 'lc3') and not git('ls-tree', '--name-only', revision, path):
            continue
        manifest = json.loads(git('show', f'{revision}:{path}') if revision else (ROOT / path).read_text())
        if revision and package == 'emulator' and manifest['name'] == '@odd-realities/emulator' and manifest.get('private'):
            continue
        name = manifest['name']
        version = manifest['version']
        if name != f'@hyperlapse122/odd-realities-{package}' or not VERSION.fullmatch(version):
            raise ValueError(f'Invalid SDK package name or version in {path}')
        manifests[package] = manifest
        records[package] = {
            'name': name,
            'version': version,
            'directory': directory,
            'archive': f'{name.removeprefix("@").replace("/", "-")}-{version}.tgz',
        }

    protocol = records['protocol']
    peer = manifests['react-native']['peerDependencies'][protocol['name']]
    if peer != protocol['version']:
        raise ValueError(f'React Native must pin its protocol peer to {protocol["version"]}')
    return records


def release_plan(tag, published):
    if not valid_release_tag(tag) or git('rev-parse', f'refs/tags/{tag}^{{commit}}') != git('rev-parse', 'HEAD'):
        raise ValueError('Release requires a v-prefixed SemVer tag at HEAD (calendar tags are forbidden)')
    matches = [f'--match={name}' for name in published if name != tag and valid_release_tag(name)]
    if not matches:
        raise ValueError('No previous published SDK release')
    previous = git('describe', '--tags', '--first-parent', '--abbrev=0', *matches, 'HEAD')
    baseline = package_records(previous)
    records = package_records()
    selected = {key: record for key, record in records.items()
                if key not in baseline or record['version'] != baseline[key]['version']}
    if not selected:
        raise ValueError(f'No SDK package versions changed since {previous}')

    pre_path = ROOT / '.changeset/pre.json'
    prerelease = pre_path.exists()
    dist_tag = 'latest'
    if prerelease:
        pre = json.loads(pre_path.read_text())
        if not isinstance(pre, dict) or pre.get('mode') != 'pre':
            raise ValueError('Invalid Changesets prerelease state. Run changeset version after pre exit.')
        dist_tag = pre.get('tag')
        if not isinstance(dist_tag, str) or dist_tag == 'latest' or not re.fullmatch(PRE_TAG, dist_tag):
            raise ValueError('Invalid Changesets prerelease tag')
    expected = dist_tag if prerelease else None
    for key, record in records.items():
        suffix = VERSION.fullmatch(record['version'])['tag']
        if suffix != expected and (suffix is not None or key in selected):
            raise ValueError(f'{record["name"]}@{record["version"]} does not match the Changesets release state')

    return {'previousTag': previous, 'distTag': dist_tag, 'prerelease': prerelease, 'packages': selected}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tag', help='select a release batch at the checked-out tag')
    parser.add_argument('--published', type=Path, help='file listing published GitHub release tags')
    args = parser.parse_args()
    if args.tag and not args.published:
        parser.error('--tag requires --published')
    try:
        print(json.dumps(release_plan(args.tag, args.published.read_text().splitlines()) if args.tag else package_records(), indent=2))
    except (KeyError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))


if __name__ == '__main__':
    main()

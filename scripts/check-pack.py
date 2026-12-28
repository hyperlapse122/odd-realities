"""Validate pnpm tarballs without extracting archive paths."""
import json
import re
import runpy
import struct
import subprocess
import sys
import tarfile
from pathlib import Path
from sdk_release import package_records

inspect = runpy.run_path(str(Path(__file__).with_name('public-check.py')))['inspect']
common = r'package/(?:package\.json|LICENSE(?:-DOCS)?|README\.md|CHANGELOG\.md|NOTICE\.md|dist/[\w/-]+\.(?:js|d\.ts))'
native = r'package/(?:even-(?:discovery|bond)\.md|expo-module\.config\.json|EvenDiscovery\.podspec|ios/EvenDiscoveryModule\.swift|android/(?:build\.gradle|src/main/(?:AndroidManifest\.xml|java/expo/modules/(?:evenbond/EvenBond|evendiscovery/EvenDiscovery)Module\.kt)))'
prebuilds = {
    'package/prebuilds/linux-x64-gnu/even_emulator_node.node': (b'\x7fELF\x02\x01', 16, '<HH', (3, 62)),
    'package/prebuilds/darwin-arm64/even_emulator_node.node': (b'\xcf\xfa\xed\xfe', 4, '<I4xI', (0x0100000C, 6)),
}
emulator_docs = {'package/docs/consumer.md'}


def check_prebuild(name, data):
    magic, offset, layout, expected = prebuilds[name]
    if (not data.startswith(magic) or len(data) < offset + struct.calcsize(layout)
            or struct.unpack_from(layout, data, offset) != expected):
        raise ValueError(f'{name}: unexpected native addon format or architecture')
    return [reason for reason in inspect(name, data)
            if reason not in {'unreviewed binary content', 'executable binary signature'}]


def check(path):
    with tarfile.open(path) as tar:
        manifest = json.load(tar.extractfile('package/package.json'))
        names = set(tar.getnames())
        if len(names) != len(tar.getmembers()):
            raise ValueError('duplicate archive members')
        records = package_records()
        protocol = records['protocol']
        sdk = manifest['name'] == records['react-native']['name']
        emulator = manifest['name'] == records['emulator']['name']
        expected = next((record for record in records.values() if record['name'] == manifest['name']), None)
        lc3 = manifest['name'] == records['lc3']['name']
        lc3_files = set()
        if lc3:
            directory = Path(__file__).resolve().parent.parent / expected['directory']
            paths = subprocess.check_output(['git', 'ls-files', '-z', '--', 'cpp/', 'android/src/main/', 'ios/'],
                                            cwd=directory)
            lc3_files = {'package/' + path.decode() for path in paths.split(b'\0') if path}
            lc3_files.update({'package/EvenLc3.podspec', 'package/expo-module.config.json',
                              'package/android/build.gradle', 'package/cpp/liblc3/LICENSE'})
        if expected is None:
            raise ValueError('unexpected package')
        emulator_assets = set()
        if emulator:
            directory = Path(__file__).resolve().parent.parent / expected['directory']
            paths = subprocess.check_output(['git', 'ls-files', '-z', '--', 'renode_assets/'], cwd=directory)
            emulator_assets = {'package/' + path.decode() for path in paths.split(b'\0') if path}
        if 'workspace:' in str(manifest) or 'catalog:' in str(manifest):
            raise ValueError('unresolved workspace metadata')
        for member in tar:
            addon = emulator and member.name in prebuilds
            if not member.isfile() or not (re.fullmatch(common, member.name) or
                                          sdk and re.fullmatch(native, member.name)
                                          or member.name in lc3_files or addon or member.name in emulator_assets
                                          or emulator and member.name in emulator_docs):
                raise ValueError(member.name)
            data = tar.extractfile(member).read()
            problems = check_prebuild(member.name, data) if addon else inspect(member.name, data)
            if problems:
                raise ValueError((member.name, problems))
        if manifest.get('private') or manifest.get('license') != 'Apache-2.0':
            raise ValueError('unexpected package visibility or license')
        if manifest.get('publishConfig', {}).get('registry') != 'https://npm.pkg.github.com':
            raise ValueError('invalid registry')
        if 'tag' in manifest['publishConfig']:
            raise ValueError('dist-tag must come from the Changesets release state')
        if manifest['version'] != expected['version'] or Path(path).name != expected['archive']:
            raise ValueError('archive does not match its SDK package manifest')
        if sdk and manifest['peerDependencies'][protocol['name']] != protocol['version']:
            raise ValueError('protocol version mismatch')
        if emulator and manifest['dependencies'][protocol['name']] != f'^{protocol["version"]}':
            raise ValueError('emulator protocol dependency did not resolve from the workspace')
        required = {'package/LICENSE', 'package/LICENSE-DOCS', 'package/README.md',
                    'package/CHANGELOG.md', 'package/NOTICE.md'}
        if sdk:
            required.update(['package/EvenDiscovery.podspec', 'package/expo-module.config.json',
                             'package/ios/EvenDiscoveryModule.swift', 'package/android/build.gradle'])
            for name in ('EvenDiscovery', 'EvenBond'):
                required.add(f'package/android/src/main/java/expo/modules/{name.lower()}/{name}Module.kt')
        if emulator:
            required.update(prebuilds)
            required.update(emulator_assets)
            required.update(emulator_docs)
        entries = {'.', './testing', './bridge'} if emulator else {'.', './transport'}
        if lc3:
            required.update(lc3_files)
            entries = {'.', './pure'}
        if sdk:
            entries.update({'./session', './emulator'})
        if set(manifest['exports']) != entries:
            raise ValueError('unexpected package exports')
        for exports in manifest['exports'].values():
            if {'types', 'default'} - exports.keys():
                raise ValueError('missing types or default export')
            required.update('package/' + path.removeprefix('./') for path in exports.values())
        if required - names:
            raise ValueError(required - names)
        print(manifest['name'], len(names), 'archive entries verified')


if __name__ == '__main__':
    for archive in sys.argv[1:]:
        check(archive)

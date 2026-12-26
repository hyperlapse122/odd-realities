"""Validate pnpm tarballs without extracting archive paths."""
import json
import re
import runpy
import sys
import tarfile
from pathlib import Path
from sdk_release import package_records

inspect = runpy.run_path(str(Path(__file__).with_name('public-check.py')))['inspect']
common = r'package/(?:package\.json|LICENSE(?:-DOCS)?|README\.md|CHANGELOG\.md|NOTICE\.md|dist/[\w/-]+\.(?:js|d\.ts))'
native = r'package/(?:even-(?:discovery|bond)\.md|expo-module\.config\.json|EvenDiscovery\.podspec|ios/EvenDiscoveryModule\.swift|android/(?:build\.gradle|src/main/(?:AndroidManifest\.xml|java/expo/modules/(?:evenbond/EvenBond|evendiscovery/EvenDiscovery)Module\.kt)))'


def check(path):
    with tarfile.open(path) as tar:
        manifest = json.load(tar.extractfile('package/package.json'))
        names = set(tar.getnames())
        records = package_records()
        protocol = records['protocol']
        sdk = manifest['name'] == records['react-native']['name']
        lynx = manifest['name'] == records['lynx']['name']
        expected = records['lynx'] if lynx else records['react-native'] if sdk else protocol
        lynx_files = {'package/OddBle.podspec', 'package/ios/OddBle.h', 'package/ios/OddBle.m',
                      'package/android/build.gradle', 'package/android/src/main/AndroidManifest.xml',
                      'package/android/src/main/java/com/oddrealities/lynx/OddBleModule.java'}
        if manifest['name'] != expected['name']:
            raise ValueError('unexpected package')
        if 'workspace:' in str(manifest) or 'catalog:' in str(manifest):
            raise ValueError('unresolved workspace metadata')
        for member in tar:
            if not member.isfile() or not (re.fullmatch(common, member.name) or
                                          sdk and re.fullmatch(native, member.name) or lynx and member.name in lynx_files):
                raise ValueError(member.name)
            problems = inspect(member.name, tar.extractfile(member).read())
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
        if (sdk or lynx) and manifest['peerDependencies'][protocol['name']] != protocol['version']:
            raise ValueError('protocol version mismatch')
        required = {'package/LICENSE', 'package/LICENSE-DOCS', 'package/README.md',
                    'package/CHANGELOG.md', 'package/NOTICE.md'}
        if sdk:
            required.update(['package/EvenDiscovery.podspec', 'package/expo-module.config.json',
                             'package/ios/EvenDiscoveryModule.swift', 'package/android/build.gradle'])
            for name in ('EvenDiscovery', 'EvenBond'):
                required.add(f'package/android/src/main/java/expo/modules/{name.lower()}/{name}Module.kt')
        if lynx:
            required.update(lynx_files)
        for entry in ['.', './transport'] + (['./session', './emulator'] if sdk or lynx else []):
            for condition in ('types', 'default'):
                required.add('package/' + manifest['exports'][entry][condition].removeprefix('./'))
        if required - names:
            raise ValueError(required - names)
        print(manifest['name'], len(names), 'archive entries verified')


if __name__ == '__main__':
    for archive in sys.argv[1:]:
        check(archive)

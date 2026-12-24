#!/usr/bin/env python3
"""Ensure or check the local Even G2/R1 firmware cache.

Usage:
  fetch_firmware.py ensure --device g2|r1|all [--offline] [--json]
  fetch_firmware.py check  --device g2|r1|all [--json]
  fetch_firmware.py ensure --device g2|r1 --version VERSION [--offline] [--json]

Pinned URLs, sizes, and SHA-256 values come from
knowledge/specs/firmware/<device>-*.metadata.json and the versions/ directory.
The default metadata stays on the previously pinned release. Select another
release explicitly with --version.
"""
import argparse
import contextlib
import fcntl
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import ssl
import stat
import sys
import tempfile
import urllib.parse
import urllib.request
import zipfile
import zlib
from dataclasses import dataclass
from pathlib import Path

DEFAULT_METADATA_DIR = Path(__file__).resolve().parents[2] / 'specs' / 'firmware'
DOWNLOAD_TIMEOUT = 30.0
CHUNK_SIZE = 64 * 1024
SHA256_RE = re.compile(r'^[0-9a-f]{64}$')
VERSION_RE = re.compile(r'^[A-Za-z0-9._-]+$')


class FetchError(Exception):
    pass


class CacheError(FetchError):
    pass


@dataclass(frozen=True)
class Artifact:
    name: str
    size: int
    sha256: str
    member: str | None = None


@dataclass(frozen=True)
class DeviceSpec:
    device: str
    version: str
    source_url: str
    source_size: int
    source_sha256: str
    artifacts: tuple[Artifact, ...]
    archive: bool


def validate_https_url(url):
    if not isinstance(url, str) or not url:
        raise FetchError('source URL must be a non-empty HTTPS URL')
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme.lower() != 'https' or not parsed.hostname:
        raise FetchError(f'non-HTTPS URL rejected: {url}')
    return url


def _require_size(value, label):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise FetchError(f'{label} must be a positive integer')
    return value


def _require_sha256(value, label):
    if not isinstance(value, str) or not SHA256_RE.fullmatch(value.lower()):
        raise FetchError(f'{label} must be a 64-character SHA-256 hex digest')
    return value.lower()


def _require_version(value):
    if not isinstance(value, str) or not VERSION_RE.fullmatch(value) or value in ('.', '..'):
        raise FetchError(f'invalid metadata version: {value!r}')
    return value


def _require_artifact_name(value, label):
    if (not isinstance(value, str) or not value or '/' in value or '\\' in value
            or '\x00' in value or value in ('.', '..')):
        raise FetchError(f'{label} must be a plain file name')
    return value


def _metadata_path(metadata_dir, device, version=None):
    if version is not None:
        version = _require_version(version)
        matches = [path for path in (metadata_dir / f'{device}-{version}.metadata.json',
                                     metadata_dir / 'versions' / f'{device}-{version}.metadata.json')
                   if path.is_file()]
    else:
        matches = sorted(metadata_dir.glob(f'{device}-*.metadata.json'))
    if len(matches) != 1:
        raise FetchError(
            f'expected one {device}-*.metadata.json in {metadata_dir}, found {len(matches)}')
    return matches[0]


def load_spec(device, metadata_dir, version=None):
    path = _metadata_path(metadata_dir, device, version)
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as exc:
        raise FetchError(f'failed to read metadata {path}: {exc}') from exc
    if not isinstance(data, dict):
        raise FetchError(f'metadata {path} must be a JSON object')
    actual_version = _require_version(data.get('version'))
    if version is not None and actual_version != version:
        raise FetchError(f'{path}: metadata version does not match selected version')
    version = actual_version
    source_url = validate_https_url(data.get('sourceUrl'))
    source_size = _require_size(data.get('sourceSize'), f'{path}: sourceSize')
    source_sha256 = _require_sha256(data.get('sourceSha256'), f'{path}: sourceSha256')

    if device == 'g2':
        artifacts = (Artifact(
            name='bundle.bin',
            size=source_size,
            sha256=source_sha256,
        ),)
        return DeviceSpec(device, version, source_url, source_size, source_sha256,
                          artifacts, archive=False)

    application = data.get('application')
    if not isinstance(application, dict):
        raise FetchError(f'{path}: application must be a JSON object')
    bin_name = _require_artifact_name(application.get('binFile'), f'{path}: application.binFile')
    dat_name = _require_artifact_name(application.get('datFile'), f'{path}: application.datFile')
    if bin_name == dat_name:
        raise FetchError(f'{path}: application binFile and datFile must differ')
    artifacts = (
        Artifact(
            name=bin_name,
            member=bin_name,
            size=_require_size(application.get('binSize'), f'{path}: application.binSize'),
            sha256=_require_sha256(application.get('binSha256'), f'{path}: application.binSha256'),
        ),
        Artifact(
            name=dat_name,
            member=dat_name,
            size=_require_size(application.get('datSize'), f'{path}: application.datSize'),
            sha256=_require_sha256(application.get('datSha256'), f'{path}: application.datSha256'),
        ),
    )
    return DeviceSpec(device, version, source_url, source_size, source_sha256,
                      artifacts, archive=True)


def _verify_file_exact(path, expected_size, expected_sha256, label):
    digest = hashlib.sha256()
    total = 0
    with open(path, 'rb') as handle:
        while total <= expected_size:
            chunk = handle.read(min(CHUNK_SIZE, expected_size + 1 - total))
            if not chunk:
                break
            total += len(chunk)
            if total > expected_size:
                raise FetchError(
                    f'{label} size mismatch: expected {expected_size} bytes, file is larger')
            digest.update(chunk)
    if total != expected_size:
        raise FetchError(
            f'{label} size mismatch: expected {expected_size} bytes, got {total}')
    actual = digest.hexdigest()
    if actual != expected_sha256:
        raise FetchError(
            f'{label} SHA-256 mismatch: expected {expected_sha256}, got {actual}')


def validate_cache(spec, target):
    if not os.path.lexists(target):
        raise CacheError(f'cache miss for {spec.device} {spec.version}: {target} not found')
    if target.is_symlink() or not target.is_dir():
        raise CacheError(f'cache invalid for {spec.device} {spec.version}: {target} is not a directory')
    for artifact in spec.artifacts:
        path = target / artifact.name
        if not os.path.lexists(path):
            raise CacheError(f'cache miss for {spec.device} {spec.version}: {path} not found')
        if path.is_symlink() or not path.is_file():
            raise CacheError(f'cache invalid for {spec.device} {spec.version}: {path} is not a regular file')
        try:
            _verify_file_exact(path, artifact.size, artifact.sha256,
                               f'cached {spec.device} {spec.version} {artifact.name}')
        except FetchError as exc:
            raise CacheError(f'cache invalid for {spec.device} {spec.version}: {exc}') from exc


class _HttpsOnlyRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_https_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _build_opener():
    paths = ssl.get_default_verify_paths()
    context = ssl.create_default_context(cafile=paths.cafile, capath=paths.capath)
    return urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=context),
        _HttpsOnlyRedirectHandler(),
    )


def _download_to_file(url, dest, expected_size, expected_sha256, timeout):
    validate_https_url(url)
    digest = hashlib.sha256()
    total = 0
    try:
        opener = _build_opener()
        request = urllib.request.Request(
            url, headers={'User-Agent': 'odd-realities-fetch-firmware/1'})
        with opener.open(request, timeout=timeout) as response, open(dest, 'wb') as out:
            while total <= expected_size:
                chunk = response.read(min(CHUNK_SIZE, expected_size + 1 - total))
                if not chunk:
                    break
                total += len(chunk)
                if total > expected_size:
                    raise FetchError(
                        f'source size mismatch for {url}: expected {expected_size} bytes, source is larger')
                out.write(chunk)
                digest.update(chunk)
    except FetchError:
        raise
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise FetchError(f'failed to download {url}: {exc}') from exc
    if total != expected_size:
        raise FetchError(
            f'source size mismatch for {url}: expected {expected_size} bytes, got {total}')
    actual = digest.hexdigest()
    if actual != expected_sha256:
        raise FetchError(
            f'source SHA-256 mismatch for {url}: expected {expected_sha256}, got {actual}')


def _validate_zip_member(info):
    name = info.filename
    if not name or '\x00' in name or '\\' in name:
        raise FetchError(f'unsafe ZIP member: {name!r}')
    if name.startswith('/') or (len(name) >= 2 and name[1] == ':'):
        raise FetchError(f'unsafe ZIP member: {name!r}')
    trimmed = name[:-1] if name.endswith('/') else name
    parts = trimmed.split('/')
    if not trimmed or any(part in ('', '.', '..') for part in parts):
        raise FetchError(f'unsafe ZIP member: {name!r}')
    mode = info.external_attr >> 16
    if stat.S_ISLNK(mode):
        raise FetchError(f'unsafe ZIP member (symlink): {name!r}')
    file_type = stat.S_IFMT(mode)
    if file_type and file_type not in (stat.S_IFREG, stat.S_IFDIR):
        raise FetchError(f'unsafe ZIP member (special file): {name!r}')
    if info.flag_bits & 0x1:
        raise FetchError(f'unsupported encrypted ZIP member: {name!r}')


def _zip_members(zf, required_names):
    found = {}
    for info in zf.infolist():
        _validate_zip_member(info)
        if info.is_dir():
            continue
        if info.filename in required_names:
            if info.filename in found:
                raise FetchError(f'duplicate ZIP member: {info.filename}')
            found[info.filename] = info
    missing = sorted(set(required_names) - set(found))
    if missing:
        raise FetchError(f'ZIP missing required member(s): {", ".join(missing)}')
    return found


def _extract_zip(spec, zip_path, staging):
    try:
        with zipfile.ZipFile(zip_path) as zf:
            members = _zip_members(zf, {artifact.member for artifact in spec.artifacts})
            for artifact in spec.artifacts:
                info = members[artifact.member]
                dest = staging / artifact.name
                digest = hashlib.sha256()
                total = 0
                with zf.open(info) as src, open(dest, 'wb') as out:
                    while total <= artifact.size:
                        chunk = src.read(min(CHUNK_SIZE, artifact.size + 1 - total))
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > artifact.size:
                            raise FetchError(
                                f'extracted {artifact.name} size mismatch: '
                                f'expected {artifact.size} bytes, file is larger')
                        out.write(chunk)
                        digest.update(chunk)
                if total != artifact.size:
                    raise FetchError(
                        f'extracted {artifact.name} size mismatch: '
                        f'expected {artifact.size} bytes, got {total}')
                actual = digest.hexdigest()
                if actual != artifact.sha256:
                    raise FetchError(
                        f'extracted {artifact.name} SHA-256 mismatch: '
                        f'expected {artifact.sha256}, got {actual}')
    except FetchError:
        raise
    except (zipfile.BadZipFile, zlib.error, OSError, RuntimeError) as exc:
        raise FetchError(f'failed to extract {zip_path.name}: {exc}') from exc


def _remove_path(path):
    if path.is_symlink() or path.is_file():
        path.unlink(missing_ok=True)
    elif path.is_dir():
        shutil.rmtree(path, ignore_errors=True)


def _install_staging(staging, target):
    backup = target.parent / f'.{target.name}.old-{secrets.token_hex(8)}'
    had_existing = os.path.lexists(target)
    if had_existing:
        os.replace(target, backup)
    try:
        os.replace(staging, target)
    except OSError:
        if had_existing and not os.path.lexists(target):
            os.replace(backup, target)
        raise
    if had_existing:
        _remove_path(backup)


def _download_device(spec, target, timeout):
    parent = target.parent
    parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f'.{target.name}.tmp-', dir=parent))
    tmp_zip = None
    try:
        if spec.archive:
            tmp_zip = parent / f'.{target.name}.zip-{secrets.token_hex(8)}'
            _download_to_file(spec.source_url, tmp_zip, spec.source_size,
                              spec.source_sha256, timeout)
            _extract_zip(spec, tmp_zip, staging)
            tmp_zip.unlink()
            tmp_zip = None
        else:
            artifact = spec.artifacts[0]
            _download_to_file(spec.source_url, staging / artifact.name,
                              artifact.size, artifact.sha256, timeout)
        _install_staging(staging, target)
        staging = None
    finally:
        if tmp_zip is not None:
            tmp_zip.unlink(missing_ok=True)
        if staging is not None:
            shutil.rmtree(staging, ignore_errors=True)


@contextlib.contextmanager
def _writer_lock(cache_root, spec):
    lock_dir = cache_root / '.locks'
    lock_dir.mkdir(parents=True, exist_ok=True)
    lock_path = lock_dir / f'{spec.device}-{spec.version}.lock'
    with open(lock_path, 'a+b') as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _result(spec, target, status):
    directory = target.resolve()
    files = []
    for artifact in spec.artifacts:
        files.append({
            'name': artifact.name,
            'path': str((target / artifact.name).resolve()),
            'size': artifact.size,
            'sha256': artifact.sha256,
        })
    return {
        'device': spec.device,
        'version': spec.version,
        'status': status,
        'directory': str(directory),
        'files': files,
    }


def check_device(device, cache_root, metadata_dir, *, version=None):
    spec = load_spec(device, metadata_dir, version)
    target = cache_root / device / spec.version
    validate_cache(spec, target)
    return _result(spec, target, 'cached')


def ensure_device(device, cache_root, metadata_dir, *, offline=False,
                  timeout=DOWNLOAD_TIMEOUT, version=None):
    spec = load_spec(device, metadata_dir, version)
    target = cache_root / device / spec.version
    if offline:
        try:
            validate_cache(spec, target)
        except CacheError as exc:
            raise CacheError(f'{exc} (offline; network disabled)') from exc
        return _result(spec, target, 'cached')
    with _writer_lock(cache_root, spec):
        try:
            validate_cache(spec, target)
            return _result(spec, target, 'cached')
        except CacheError:
            pass
        _download_device(spec, target, timeout)
        return _result(spec, target, 'downloaded')


def resolve_cache_root(cli_value=None):
    if cli_value:
        return Path(cli_value).expanduser().resolve()
    env_value = os.environ.get('EVEN_FIRMWARE_CACHE')
    if env_value:
        return Path(env_value).expanduser().resolve()
    home = os.environ.get('HOME')
    base = Path(home).expanduser() if home else Path.home()
    return (base / '.cache' / 'odd-realities' / 'firmware').resolve()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', nargs='?', choices=('ensure', 'check'), default='ensure')
    parser.add_argument('--device', choices=('g2', 'r1', 'all'), default='all')
    parser.add_argument('--version', help='select a pinned version for one device')
    parser.add_argument('--offline', action='store_true',
                        help='use the cache only; never open the network')
    parser.add_argument('--json', action='store_true', help='print JSON output')
    parser.add_argument('--cache-dir', help='firmware cache root')
    parser.add_argument('--metadata-dir', help='directory with firmware metadata JSON files')
    parser.add_argument('--timeout', type=float, default=DOWNLOAD_TIMEOUT,
                        help='network timeout in seconds')
    args = parser.parse_args(argv)
    if args.version and args.device == 'all':
        parser.error('--version requires --device g2 or r1')

    cache_root = resolve_cache_root(args.cache_dir)
    metadata_dir = (Path(args.metadata_dir).expanduser().resolve()
                    if args.metadata_dir else DEFAULT_METADATA_DIR)
    devices = ['g2', 'r1'] if args.device == 'all' else [args.device]
    try:
        results = []
        for device in devices:
            if args.command == 'check':
                results.append(check_device(device, cache_root, metadata_dir, version=args.version))
            else:
                results.append(ensure_device(
                    device, cache_root, metadata_dir,
                    offline=args.offline, timeout=args.timeout, version=args.version))
    except (FetchError, OSError) as exc:
        if args.json:
            print(json.dumps({
                'ok': False,
                'command': args.command,
                'offline': args.offline,
                'cacheDir': str(cache_root),
                'error': str(exc),
            }, indent=2))
        else:
            print(f'error: {exc}', file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps({
            'ok': True,
            'command': args.command,
            'offline': args.offline,
            'cacheDir': str(cache_root),
            'devices': results,
        }, indent=2))
    else:
        for result in results:
            print(f"{result['device']} {result['version']} {result['status']} {result['directory']}")
    return 0


if __name__ == '__main__':
    sys.exit(main())

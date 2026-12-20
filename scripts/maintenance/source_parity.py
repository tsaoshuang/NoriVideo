#!/usr/bin/env python3
"""Compare a Git tree to the production build inputs without exporting server data."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile

ROOTS = 'src lib standards skills public scripts messages prisma config'.split()
FILES = ('Dockerfile .dockerignore middleware.ts next-env.d.ts next.config.ts package.json '
         'package-lock.json postcss.config.mjs tsconfig.app-check.json tsconfig.json '
         'docker-compose.yml docker-compose.prod.yml').split()
PRIVATE = {'config/services.json', 'config/services.prod.json',
           'config/services.prod.json.bak-20261109-150632', 'config/services.prod.json.bak-pre-kuaizi-20260828121056'}
LOCAL = {'scripts/maintenance/' + name for name in (
    'README.md', 'build-space.md', 'prepare-build-space.py', 'test_build_space.py',
    'source_parity.py', 'test_source_parity.py', 'source-parity.md')}
CDP = 'scripts/frameos-cdp.mjs'
GUARD = 'scripts/guards/api-route-contract-guard.mjs'
DDL = 'prisma/migrations/20261217_workflow_skill_packages/migration.sql'
LEGACY = DDL.replace('20261217', '20261214')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def runtime_package(data):
    obj = json.loads(data)
    obj['scripts'] = {k: v for k, v in obj['scripts'].items() if not k.startswith('test:')}
    return digest(json.dumps(obj, sort_keys=True).encode())


def manifest(repo, ref, release):
    if not re.fullmatch('[a-z0-9][a-z0-9-]{1,70}', release):
        raise ValueError('invalid release name')
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repo)
    commit = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').decode().strip()
    raw = git('archive', commit, '--', *ROOTS, *FILES)
    hashes = {}
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        for item in archive:
            name = item.name
            if item.isdir() or name in LOCAL:
                continue
            if not item.isfile() or name in PRIVATE:
                raise ValueError('unexpected Git entry ' + name)
            data = archive.extractfile(item).read()
            if name == 'package.json':
                package = runtime_package(data)
            if name == 'scripts/maintenance/hook.sh':
                data += ('\nif [[ $1 == success || $1 == finish ]]; then\n  '
                         f'/usr/local/sbin/norivideo-build-space accept {release}\nfi\n').encode()
            hashes[name] = digest(data)
    return dict(commit=commit, release=release, package=package, files=hashes)


def inventory(root, release, helper, maintenance):
    files = {}
    for folder in ROOTS:
        base = root / folder
        if base.is_symlink() or not base.is_dir():
            raise ValueError('unexpected directory ' + folder)
        for parent, dirs, names in os.walk(base, onerror=raise_error):
            for name in dirs + names:
                path = Path(parent) / name
                key = path.relative_to(root).as_posix()
                if key in PRIVATE or key in LOCAL:
                    if path.is_dir():
                        raise ValueError('unexpected directory ' + key)
                    continue
                if path.is_symlink():
                    raise ValueError('unexpected link ' + key)
                if name in names:
                    files[key] = path
    files.update({name: root / name for name in FILES})
    for name in ('hook.sh', 'release.cjs'):
        files['scripts/maintenance/' + name] = release / 'maintenance' / name
    for name in ('proxy.conf', 'server.conf', 'wait.html'):
        files['scripts/maintenance/' + name] = maintenance / name
    files['scripts/maintenance/build-space.py'] = helper
    for key, path in files.items():
        if path.is_symlink() or not path.is_file():
            raise ValueError('missing or unsafe ' + key)
    return {k: digest(p.read_bytes()) for k, p in files.items()}, runtime_package(files['package.json'].read_bytes())


def raise_error(error):
    raise error


def differences(expected, actual, package):
    wanted = expected['files']
    known = set()
    if wanted['package.json'] != actual.get('package.json') and package == expected['package']:
        known.add('package.json')
    if (wanted.get(DDL) == 'b77eab200c2bee48fdb24ba64b2e3163d3297c16a0cc9beae82d59e20a14ef07'
            and DDL not in actual and LEGACY not in wanted
            and actual.get(LEGACY) == '49fdf5aad951c7c0c039f3ecb4e354ce3bb1381410f42263dc7cbbfb95dfc94b'):
        known.update((DDL, LEGACY))
    if CDP not in wanted and actual.get(CDP) == '328436777bf227767af30e6dc8217d08b43d91f5a4dd799d725beb2a7be411bf':
        known.add(CDP)
    if (wanted.get(GUARD) == '2cff0775827ffd4bcd66510db892fb807bbcffe3d2bcd789bc181fc3b1fd342b'
            and actual.get(GUARD) == 'bfabb3c99cf649b0e7445b76d32f087a7febb2c28eeec2caf0b31ec19f89e419'):
        known.add(GUARD)
    changed = {k for k in wanted.keys() | actual.keys() if wanted.get(k) != actual.get(k)}
    return sorted(known & changed), sorted(changed - known)


def check(expected, strict=False):
    root = Path('/opt/norivideo')
    if not re.fullmatch('[a-z0-9][a-z0-9-]{1,70}', expected['release']):
        raise ValueError('invalid release name')
    release = root / 'releases' / expected['release']
    live = subprocess.check_output(['docker', 'inspect', '-f', '{{.Image}} {{.State.Health.Status}}',
                                    'nori-app', 'norivideo-admin-1'], text=True, timeout=20)
    if live.splitlines() != [(release / 'verified').read_text().strip() + ' healthy'] * 2:
        raise SystemExit('wrong or unhealthy live release')
    actual, package = inventory(root, release, Path('/usr/local/sbin/norivideo-build-space'), Path('/opt/lanmiao-maintenance'))
    known, unknown = differences(expected, actual, package)
    print('source parity', expected['commit'], expected['release'], 'checked', len(expected['files']))
    for label, names in [('known', known), ('unexpected', unknown)]:
        for name in names:
            print(label, json.dumps(name))
    if unknown or (strict and known):
        raise SystemExit(1)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('manifest', type=Path)
    cli.add_argument('--strict', action='store_true')
    args = cli.parse_args()
    check(json.loads(args.manifest.read_text()), args.strict)

import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

import source_parity as parity


class SourceParity(unittest.TestCase):
    def test_test_commands_do_not_hide_runtime_changes(self):
        def package(build='next build', test='a', version='1'):
            return parity.runtime_package(json.dumps({'scripts': {'build': build, 'test:all': test},
                                                      'dependencies': {'lib': version}}))
        self.assertEqual(package(), package(test='b'))
        self.assertNotEqual(package(), package(build='other'))
        self.assertNotEqual(package(), package(version='2'))

    def test_added_missing_and_changed_source_fail(self):
        expected = {'files': {'package.json': 'a', 'src/missing': 'x', 'src/change': 'a'}, 'package': 'p'}
        actual = {'package.json': 'b', 'src/new': 'x', 'src/change': 'b'}
        known, unknown = parity.differences(expected, actual, 'p')
        self.assertEqual(known, ['package.json'])
        self.assertEqual(unknown, ['src/change', 'src/missing', 'src/new'])
        self.assertIn('package.json', parity.differences(expected, actual, 'changed')[1])

    def test_legacy_migration_requires_both_exact_hashes(self):
        expected = {'files': {'package.json': 'p', parity.DDL: 'b77eab200c2bee48fdb24ba64b2e3163d3297c16a0cc9beae82d59e20a14ef07'}}
        actual = {'package.json': 'p', parity.LEGACY: '49fdf5aad951c7c0c039f3ecb4e354ce3bb1381410f42263dc7cbbfb95dfc94b'}
        self.assertFalse(parity.differences(expected, actual, '')[1])
        for name in [parity.LEGACY, parity.CDP, parity.GUARD]:
            self.assertIn(name, parity.differences(expected, {**actual, name: 'changed'}, '')[1])
        expected['files'][parity.DDL] = 'new'
        self.assertIn(parity.DDL, parity.differences(expected, actual, '')[1])

    def test_installed_tools_and_ignored_private_configuration(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for folder in parity.ROOTS:
                (root / folder).mkdir()
            (root / 'maintenance').mkdir()
            for name in parity.FILES + ['maintenance/hook.sh', 'maintenance/release.cjs', 'proxy.conf',
                                        'server.conf', 'wait.html', 'helper', 'config/services.json']:
                (root / name).write_text('{}')
            (root / 'package.json').write_text('{"scripts": {}}')
            files, _ = parity.inventory(root, root, root / 'helper', root)
            self.assertNotIn('config/services.json', files)
            self.assertEqual(files['scripts/maintenance/build-space.py'], hashlib.sha256(b'{}').hexdigest())
            (root / 'src/unexpected').symlink_to(root / 'config/services.json')
            with self.assertRaisesRegex(ValueError, 'unexpected link'):
                parity.inventory(root, root, root / 'helper', root)

    def test_release_adapter_is_repeatable_and_checks_tools(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'maintenance').mkdir()
            source = Path(__file__).resolve().parent
            sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=source, text=True).strip()
            files = {'prepare.sh': 'r=$PWD/releases/demo\nprev=$PWD/releases/prior\nbase=/var/tmp/nori-demo\nprior=/var/tmp/nori-prior/app\n',
                     'build.sh': 'build=/var/tmp/nori-demo/app\n', 'post.sh': 'set -e\n',
                     'maintenance/hook.sh': 'set -e\n', 'validate.py': f"HEAD='{sha}'\n"}
            for name, data in files.items():
                (root / name).write_text(data)
            hashes = root / 'tools.sha256'
            hashes.write_text(''.join(parity.digest(data.encode()) + '  ' + name + '\n' for name, data in files.items()))
            cmd = ['python3', '-B', source / 'prepare-build-space.py', root]
            subprocess.run(cmd, check=True)
            first = hashes.read_bytes()
            subprocess.run(cmd, check=True)
            self.assertEqual(first, hashes.read_bytes())
            self.assertEqual((root / 'post.sh').read_text().count('python3 -B maintenance/source_parity.py'), 1)
            data = json.loads((root / 'maintenance/source-parity.json').read_text())
            self.assertEqual(data['commit'], sha)
            self.assertEqual(data['release'], 'demo')
            (root / 'maintenance/source-parity.json').write_text('{}')
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)


if __name__ == '__main__':
    unittest.main()

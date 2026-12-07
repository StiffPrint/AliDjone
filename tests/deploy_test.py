import importlib.util
from contextlib import closing
import io
import json
from pathlib import Path
import sqlite3
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "receiver", Path(__file__).resolve().parents[1] / "deploy/receive-release.py")
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class DeploymentTests(unittest.TestCase):
    def archive(self, directory, members):
        archive = directory / "release.tar.gz"
        with tarfile.open(archive, "w:gz") as bundle:
            for name, content, kind in members:
                member = tarfile.TarInfo(name)
                member.type = kind
                if kind == tarfile.REGTYPE:
                    member.size = len(content)
                    bundle.addfile(member, io.BytesIO(content))
                else:
                    member.linkname = "/etc/passwd"
                    bundle.addfile(member)
        return archive

    def test_valid_archive_requires_revision_and_all_runtime_files(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            members = [(name, b"a" * 40 if name == "REVISION" else b"ok", tarfile.REGTYPE)
                       for name in receiver.REQUIRED]
            archive = self.archive(directory, members)
            destination = directory / "extracted"
            destination.mkdir()
            self.assertEqual(receiver.extract_release(archive, destination), "a" * 40)
            self.assertTrue((destination / "server/server.mjs").is_file())

    def test_old_release_without_storage_guard_contract_is_rejected_before_activation(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            members = [(name, b"a" * 40 if name == "REVISION" else b"ok", tarfile.REGTYPE)
                       for name in receiver.REQUIRED if name != "tests/backup-manager.test.mjs"]
            archive = self.archive(directory, members)
            destination = directory / "extracted"
            destination.mkdir()
            with self.assertRaisesRegex(ValueError, "Required release files"):
                receiver.extract_release(archive, destination)

    def test_unsafe_archives_are_rejected(self):
        bad_cases = [
            [("../escaped", b"bad", tarfile.REGTYPE)],
            [("/etc/passwd", b"bad", tarfile.REGTYPE)],
            [("data/warehouse.sqlite", b"bad", tarfile.REGTYPE)],
            [("public/.env.production", b"synthetic", tarfile.REGTYPE)],
            [("server/data/warehouse.sqlite", b"synthetic", tarfile.REGTYPE)],
            [("tests/fixtures/local.sqlite-wal", b"synthetic", tarfile.REGTYPE)],
            [("deploy/outputs/key.pem", b"synthetic", tarfile.REGTYPE)],
            [("server/ID_ED25519", b"synthetic", tarfile.REGTYPE)],
            [("public/link", b"", tarfile.SYMTYPE)],
            [("public/link", b"", tarfile.LNKTYPE)],
            [("public/device", b"", tarfile.CHRTYPE)],
            [("public/app.js", b"one", tarfile.REGTYPE), ("public/app.js", b"two", tarfile.REGTYPE)],
            [("REVISION", b"not-a-sha", tarfile.REGTYPE)],
        ]
        for members in bad_cases:
            with self.subTest(members=members), tempfile.TemporaryDirectory() as temp:
                directory = Path(temp)
                archive = self.archive(directory, members)
                destination = directory / "extracted"
                destination.mkdir()
                with self.assertRaises(ValueError):
                    receiver.extract_release(archive, destination)

    def test_build_and_receiver_private_content_filters_match(self):
        paths = ['public/app.js', 'server/database-safety.mjs', 'scripts/backup.mjs',
                 'public/.env', 'server/.ENV.production', 'tests/data/example.json',
                 'lib/backups/file', 'deploy/outputs/file', 'tests/a.sqlite',
                 'tests/a.sqlite3-shm', 'tests/a.db-journal', 'public/server.key',
                 'deploy/id_ed25519', 'deploy/.netrc', 'scripts/__pycache__/x.pyc',
                 'public/link\\.env', 'public/../app.js', 'lib/a.sqlite.backup',
                 'deploy/id_ed25519_sk', 'public/secrets/anything.json', 'public/key.ppk']
        module = (Path(__file__).resolve().parents[1] / 'scripts/release-content.mjs').as_uri()
        code = 'import {isReleaseContentPath} from ' + json.dumps(module) + ';console.log(JSON.stringify(JSON.parse(process.argv[1]).map(isReleaseContentPath)))'
        actual = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', code, json.dumps(paths)], text=True))
        self.assertEqual(actual, [receiver.release_content_allowed(path) for path in paths])
        self.assertEqual(actual[:3], [True] * 3)
        self.assertFalse(any(actual[3:]))

    def test_build_omits_nested_private_files_and_symlinks(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in ('server', 'lib', 'public', 'scripts', 'tests', 'deploy'):
                (root / name).mkdir()
            for name in ('package.json', 'package-lock.json', 'README.md', 'public/app.js'):
                (root / name).write_text('synthetic fixture')
            for name in ('public/.env.production', 'server/data/live.sqlite', 'tests/fixture.sqlite.backup', 'deploy/private.key'):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('synthetic private fixture')
            (root / 'public/alias.js').symlink_to(root / 'public/app.js')
            script = Path(__file__).resolve().parents[1] / 'scripts/build.mjs'
            subprocess.check_output(['node', str(script)], cwd=root, text=True)
            self.assertTrue((root / 'dist/public/app.js').is_file())
            for name in ('public/.env.production', 'server/data', 'tests/fixture.sqlite.backup', 'deploy/private.key', 'public/alias.js'):
                self.assertFalse((root / 'dist' / name).exists(), name)

    def workspace(self, root):
        root = root.resolve()
        base = root / 'releases'
        base.mkdir()
        old, new = base / 'old', base / 'new'
        old.mkdir(); new.mkdir()
        (base / 'current').symlink_to(old)
        storage = root / 'persistent'
        storage.mkdir()
        database, guard = storage / 'warehouse.sqlite', storage / 'deployment.guard'
        with closing(sqlite3.connect(database)) as db, db:
            db.executescript('PRAGMA user_version=1; CREATE TABLE stock(id TEXT PRIMARY KEY, quantity INTEGER); INSERT INTO stock VALUES("camera",7);')
        return base, old, new, database, guard

    def read_database(self, path):
        with closing(sqlite3.connect(path)) as db:
            return (db.execute('PRAGMA user_version').fetchone()[0], db.execute('SELECT * FROM stock ORDER BY id').fetchall(), db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall())

    def test_failed_migration_restores_data_and_schema_before_old_code_stamps_version(self):
        with tempfile.TemporaryDirectory() as temp:
            base, old, new, database, guard = self.workspace(Path(temp))
            before = self.read_database(database)
            events = []
            def run(*args, **kwargs):
                events.append(args)
                if args[1] != 'start':
                    return
                if (base / 'current').resolve() == new:
                    self.assertTrue(guard.exists())
                    with closing(sqlite3.connect(database)) as db, db:
                        db.executescript('CREATE TABLE repairs(id TEXT); PRAGMA user_version=2; UPDATE stock SET quantity=3;')
                else:
                    self.assertEqual(self.read_database(database), before)
                    with closing(sqlite3.connect(database)) as db, db:
                        db.execute('PRAGMA user_version=1')
            with patch.multiple(receiver, BASE=base, DATABASE=database, GUARD=guard), patch.object(receiver, 'run', side_effect=run), patch.object(receiver, 'wait_healthy', side_effect=[RuntimeError('unhealthy'), None]) as health:
                with self.assertRaisesRegex(RuntimeError, 'unhealthy'):
                    receiver.activate_release(new, old, 'a' * 40)
            self.assertEqual(self.read_database(database), before)
            self.assertEqual((base / 'current').resolve(), old)
            self.assertFalse(guard.exists())
            self.assertEqual([event[1] for event in events], ['stop', 'start', 'stop', 'start'])
            self.assertEqual(health.call_args_list[0].kwargs, {'write_blocked': True})
            snapshots = list((database.parent / 'deployment-backups').glob('*.sqlite'))
            self.assertEqual(len(snapshots), 1)
            self.assertEqual(snapshots[0].stat().st_mode & 0o777, 0o600)

    def test_successful_migration_preserves_stock_and_opens_writes_only_after_health(self):
        with tempfile.TemporaryDirectory() as temp:
            base, old, new, database, guard = self.workspace(Path(temp))
            def run(*args, **kwargs):
                if args[1] == 'start':
                    self.assertTrue(guard.exists())
                    with closing(sqlite3.connect(database)) as db, db:
                        db.executescript('CREATE TABLE repairs(id TEXT); PRAGMA user_version=2;')
            def healthy(*args, **kwargs):
                self.assertTrue(guard.exists())
                self.assertTrue(kwargs['write_blocked'])
            with patch.multiple(receiver, BASE=base, DATABASE=database, GUARD=guard), patch.object(receiver, 'run', side_effect=run), patch.object(receiver, 'wait_healthy', side_effect=healthy):
                receiver.activate_release(new, old, 'b' * 40)
            self.assertEqual(self.read_database(database)[:2], (2, [('camera', 7)]))
            self.assertEqual((base / 'current').resolve(), new)
            self.assertFalse(guard.exists())

    def test_guard_disappearing_never_rolls_back_newly_accepted_data(self):
        with tempfile.TemporaryDirectory() as temp:
            base, old, new, database, guard = self.workspace(Path(temp))
            def unblocked(*args, **kwargs):
                guard.unlink()
                with closing(sqlite3.connect(database)) as db, db:
                    db.execute('INSERT INTO stock VALUES("sale-after-unblock",1)')
                raise RuntimeError('health failed after writes opened')
            with patch.multiple(receiver, BASE=base, DATABASE=database, GUARD=guard), patch.object(receiver, 'run') as run, patch.object(receiver, 'wait_healthy', side_effect=unblocked), patch.object(receiver, 'restore_snapshot') as restore:
                with self.assertRaisesRegex(RuntimeError, 'rollback is forbidden'):
                    receiver.activate_release(new, old, 'c' * 40)
            restore.assert_not_called()
            self.assertEqual([call.args[1] for call in run.call_args_list], ['stop', 'start'])
            self.assertEqual((base / 'current').resolve(), new)
            self.assertIn(('sale-after-unblock', 1), self.read_database(database)[1])

    def test_rollback_health_failure_retains_guard_without_second_database_restore(self):
        with tempfile.TemporaryDirectory() as temp:
            base, old, new, database, guard = self.workspace(Path(temp))
            with patch.multiple(receiver, BASE=base, DATABASE=database, GUARD=guard), patch.object(receiver, 'run'), patch.object(receiver, 'wait_healthy', side_effect=RuntimeError('unhealthy')), patch.object(receiver, 'restore_snapshot', wraps=receiver.restore_snapshot) as restore:
                with self.assertRaisesRegex(RuntimeError, 'manual recovery'):
                    receiver.activate_release(new, old, 'd' * 40)
            self.assertEqual(restore.call_count, 1)
            self.assertTrue(guard.exists())
            self.assertEqual(len(list((database.parent / 'deployment-backups').glob('*.sqlite'))), 1)

    def test_missing_database_existing_guard_and_storage_symlinks_fail_before_stop(self):
        for mode in ('missing', 'guard', 'symlink', 'inside-release'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as temp:
                base, old, new, database, guard = self.workspace(Path(temp))
                if mode == 'missing': database.unlink()
                elif mode == 'guard': guard.write_text('retained for recovery')
                elif mode == 'symlink':
                    target = database.with_name('original.sqlite'); database.rename(target); database.symlink_to(target)
                else:
                    target = old / database.name; database.rename(target); database = target
                with patch.multiple(receiver, BASE=base, DATABASE=database, GUARD=guard), patch.object(receiver, 'run') as run:
                    with self.assertRaises(RuntimeError): receiver.activate_release(new, old, 'e' * 40)
                run.assert_not_called()

    def test_snapshot_failure_restarts_old_service_without_switching_or_migrating(self):
        with tempfile.TemporaryDirectory() as temp:
            base, old, new, database, guard = self.workspace(Path(temp))
            before = self.read_database(database)
            with patch.multiple(receiver, BASE=base, DATABASE=database, GUARD=guard), patch.object(receiver, 'run') as run, patch.object(receiver, 'predeployment_snapshot', side_effect=RuntimeError('snapshot failed')), patch.object(receiver, 'wait_healthy'), patch.object(receiver, 'restore_snapshot') as restore:
                with self.assertRaisesRegex(RuntimeError, 'snapshot failed'):
                    receiver.activate_release(new, old, 'f' * 40)
            self.assertEqual(self.read_database(database), before)
            self.assertEqual((base / 'current').resolve(), old)
            self.assertEqual([call.args[1] for call in run.call_args_list], ['stop', 'stop', 'start'])
            self.assertFalse(guard.exists())
            restore.assert_not_called()

    def test_restore_failure_retains_guard_snapshot_and_never_starts_old_code(self):
        with tempfile.TemporaryDirectory() as temp:
            base, old, new, database, guard = self.workspace(Path(temp))
            with patch.multiple(receiver, BASE=base, DATABASE=database, GUARD=guard), patch.object(receiver, 'run') as run, patch.object(receiver, 'wait_healthy', side_effect=RuntimeError('unhealthy')), patch.object(receiver, 'restore_snapshot', side_effect=RuntimeError('restore failed')):
                with self.assertRaisesRegex(RuntimeError, 'manual recovery'):
                    receiver.activate_release(new, old, 'a' * 40)
            self.assertEqual([call.args[1] for call in run.call_args_list], ['stop', 'start', 'stop', 'stop'])
            self.assertTrue(guard.exists())
            self.assertEqual(len(list((database.parent / 'deployment-backups').glob('*.sqlite'))), 1)

    def test_health_requires_write_block_before_migration_commit(self):
        class HealthResponse:
            def __init__(self, value): self.value = value
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self): return json.dumps(self.value).encode()
        rejected = HealthResponse({'ok': True, 'revision': 'a' * 40, 'writeBlocked': False})
        accepted = HealthResponse({'ok': True, 'revision': 'a' * 40, 'writeBlocked': True})
        with patch.object(receiver.urllib.request, 'urlopen', side_effect=[rejected, accepted]) as get, patch.object(receiver.time, 'sleep'):
            receiver.wait_healthy('a' * 40, write_blocked=True)
        self.assertEqual(get.call_count, 2)


if __name__ == "__main__":
    unittest.main()

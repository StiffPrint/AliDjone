#!/usr/bin/python3
"""Root-owned, forced SSH receiver. Read only a release archive from stdin."""
import fcntl
from contextlib import closing
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import uuid

BASE = Path("/opt/alidjone")
RELEASES = BASE / "releases"
NODE = "/opt/alidjone-runtime/bin/node"
SERVICE = "alidjone.service"
DATABASE = Path("/var/lib/alidjone/warehouse.sqlite")
GUARD = Path("/var/lib/alidjone/deployment.guard")
ALLOWED = {"server", "lib", "public", "scripts", "tests", "deploy",
           "package.json", "package-lock.json", "README.md", "REVISION"}
REQUIRED = {"server/server.mjs", "server/auth.mjs", "server/store.mjs",
            "lib/warehouse.mjs", "lib/finance.mjs", "public/index.html",
            "public/app.js", "public/style.css", "package.json", "REVISION",
            "server/storage-config.mjs", "server/backup-manager.mjs",
            "tests/backup-manager.test.mjs", "tests/storage-config.test.mjs",
            "tests/operating-cycle.test.mjs"}
MAX_ARCHIVE = 20 * 1024 * 1024
MAX_CONTENT = 80 * 1024 * 1024
PRIVATE_DIRECTORIES = {"data", "backups", "outputs", "secrets", ".secrets", "node_modules", ".git", ".ssh", ".codex", ".agents", "__pycache__"}
PRIVATE_NAMES = {"admin-access.txt", ".netrc", ".npmrc", "credentials.json", "credentials.txt", "secrets.json"}
PRIVATE_SUFFIX = re.compile(r"(?:\.sqlite[^/]*|\.db(?:[-.][^/]*)?|\.(?:pem|key|p12|pfx|p8|ppk|jks|keystore|pyc|pyo))$", re.I)
PRIVATE_KEY_NAME = re.compile(r"^id_(?:rsa|dsa|ecdsa|ed25519|xmss)(?:$|[_.])", re.I)


def release_content_allowed(path):
    """The build and receiver both exclude private content at every depth."""
    if "\\" in path or "\0" in path:
        return False
    return all(part != ".." and part.lower() not in PRIVATE_DIRECTORIES
               and part.lower() not in PRIVATE_NAMES
               and not part.lower().startswith((".env", ".dev.vars"))
               and not PRIVATE_SUFFIX.search(part)
               and not PRIVATE_KEY_NAME.search(part)
               for part in path.split("/") if part)


def extract_release(archive, destination):
    """Reject traversal, links, devices, duplicate names and oversized releases."""
    files, total = set(), 0
    with tarfile.open(archive, "r:gz") as bundle:
        members = bundle.getmembers()
        if len(members) > 2000:
            raise ValueError("Too many archive members")
        for member in members:
            raw = member.name
            while raw.startswith("./"):
                raw = raw[2:]
            if raw in ("", ".") and member.isdir():
                continue
            path = PurePosixPath(raw)
            if (not release_content_allowed(raw) or path.is_absolute() or ".." in path.parts or not path.parts
                    or path.parts[0] not in ALLOWED):
                raise ValueError("Invalid archive path")
            if not (member.isfile() or member.isdir()):
                raise ValueError("Only regular files and directories are allowed")
            target = destination.joinpath(*path.parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True, mode=0o755)
                continue
            name = str(path)
            if name in files or member.size < 0:
                raise ValueError("Duplicate or invalid archive member")
            files.add(name)
            total += member.size
            if total > MAX_CONTENT:
                raise ValueError("Unpacked release exceeds size limit")
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
            with bundle.extractfile(member) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            target.chmod(0o644)
    if not REQUIRED.issubset(files):
        raise ValueError("Required release files are missing")
    revision = (destination / "REVISION").read_text().strip()
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Invalid release revision")
    return revision


def run(*args, **kwargs):
    subprocess.run(args, check=True, timeout=120, **kwargs)


def switch_release(target):
    temporary = BASE / (".current-" + uuid.uuid4().hex)
    try:
        temporary.symlink_to(target)
        os.replace(temporary, BASE / "current")
    finally:
        temporary.unlink(missing_ok=True)


def wait_healthy(revision=None, write_blocked=False):
    for _ in range(40):
        try:
            with urllib.request.urlopen("http://127.0.0.1:5180/healthz", timeout=2) as response:
                result = json.load(response)
            if (result.get("ok") is True
                    and (revision is None or result.get("revision") == revision)
                    and (not write_blocked or result.get("writeBlocked") is True)):
                return
        except (OSError, ValueError):
            pass
        time.sleep(0.5)
    raise RuntimeError("Release failed its health/revision check")


def no_symlinks(path):
    if any(item.is_symlink() for item in (path, *path.parents)):
        raise RuntimeError("Deployment storage must not contain symlinks")


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def check_storage():
    no_symlinks(DATABASE)
    no_symlinks(GUARD)
    if not DATABASE.is_file() or BASE.resolve() in DATABASE.resolve().parents:
        raise RuntimeError("Persistent production database is missing or inside releases")
    if GUARD.exists():
        raise RuntimeError("An existing deployment guard requires manual recovery")
    for suffix in ("-wal", "-shm", "-journal"):
        no_symlinks(Path(str(DATABASE) + suffix))
    return DATABASE.stat()


def verify_database(connection):
    connection.execute("PRAGMA trusted_schema=OFF")
    if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise RuntimeError("Deployment snapshot failed SQLite integrity check")
    if connection.execute("PRAGMA foreign_key_check").fetchall():
        raise RuntimeError("Deployment snapshot has broken foreign keys")
    version = connection.execute("PRAGMA user_version").fetchone()[0]
    if version not in (1, 2):
        raise RuntimeError("Unsupported deployment database schema")
    return version


def predeployment_snapshot():
    directory = DATABASE.parent / "deployment-backups"
    no_symlinks(directory)
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.stat().st_uid != os.geteuid():
        raise RuntimeError("Deployment snapshot directory has an unexpected owner")
    directory.chmod(0o700)
    fd, name = tempfile.mkstemp(prefix="before-deploy-", suffix=".sqlite", dir=directory)
    os.close(fd)
    snapshot = Path(name)
    try:
        with closing(sqlite3.connect(DATABASE.resolve().as_uri() + "?mode=ro", uri=True)) as source, closing(sqlite3.connect(snapshot)) as target:
            version = verify_database(source)
            source.backup(target)
            if verify_database(target) != version:
                raise RuntimeError("Deployment snapshot changed schema version")
        snapshot.chmod(0o600)
        sync_directory(directory)
        return snapshot
    except BaseException:
        snapshot.unlink(missing_ok=True)
        raise


def restore_snapshot(snapshot, ownership):
    no_symlinks(DATABASE)
    for suffix in ("-wal", "-shm", "-journal"):
        no_symlinks(Path(str(DATABASE) + suffix))
    with closing(sqlite3.connect(snapshot.resolve().as_uri() + "?mode=ro", uri=True)) as source, closing(sqlite3.connect(DATABASE)) as target:
        version = verify_database(source)
        source.backup(target)
        if verify_database(target) != version:
            raise RuntimeError("Restored database schema differs from snapshot")
    for path in (DATABASE, Path(str(DATABASE) + "-wal"), Path(str(DATABASE) + "-shm")):
        if path.exists():
            os.chown(path, ownership.st_uid, ownership.st_gid)
            path.chmod(0o600)


def create_guard(revision, snapshot):
    fd = os.open(GUARD, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as guard:
        json.dump({"revision": revision, "snapshot": str(snapshot)}, guard)
        guard.flush()
        os.fsync(guard.fileno())
    sync_directory(GUARD.parent)


def activate_release(release, previous, revision):
    ownership = check_storage()
    snapshot, guarded, switched = None, False, False
    run("systemctl", "stop", SERVICE)
    try:
        snapshot = predeployment_snapshot()
        create_guard(revision, snapshot)
        guarded = True
        switch_release(release)
        switched = True
        run("systemctl", "start", SERVICE)
        wait_healthy(revision, write_blocked=True)
        # This is the commit point. Never restore the database after writes open.
        GUARD.unlink()
        sync_directory(GUARD.parent)
    except BaseException as deployment_error:
        if guarded and not GUARD.exists():
            raise RuntimeError("Writes were unblocked; automatic database rollback is forbidden") from deployment_error
        if not guarded and (GUARD.exists() or GUARD.is_symlink()):
            raise RuntimeError("An unexpected deployment guard requires manual recovery") from deployment_error
        print("Deployment failed before commit; restoring the verified snapshot", file=sys.stderr)
        try:
            run("systemctl", "stop", SERVICE)
            if switched:
                restore_snapshot(snapshot, ownership)
            switch_release(previous)
            run("systemctl", "start", SERVICE)
            # Old code may not understand the guard, but restoration is complete.
            # No failure after this point may trigger another database restore.
            wait_healthy()
            if guarded:
                GUARD.unlink()
                sync_directory(GUARD.parent)
        except BaseException as rollback_error:
            try:
                run("systemctl", "stop", SERVICE)
            except BaseException:
                pass
            raise RuntimeError("Deployment recovery failed; retain snapshot and guard for manual recovery") from rollback_error
        raise


def main():
    if os.geteuid() != 0:
        raise RuntimeError("Receiver must run via the restricted sudo rule")
    os.umask(0o022)
    with open("/run/lock/alidjone-deploy.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        RELEASES.mkdir(parents=True, exist_ok=True)
        previous = (BASE / "current").resolve(strict=True)
        with tempfile.TemporaryDirectory(prefix="alidjone-upload-") as upload:
            archive = Path(upload) / "release.tar.gz"
            size = 0
            with archive.open("wb") as output:
                while chunk := sys.stdin.buffer.read(64 * 1024):
                    size += len(chunk)
                    if size > MAX_ARCHIVE:
                        raise ValueError("Release archive exceeds size limit")
                    output.write(chunk)
            stage = Path(tempfile.mkdtemp(prefix=".staging-", dir=RELEASES))
            try:
                revision = extract_release(archive, stage)
                release = RELEASES / (revision + "-" + uuid.uuid4().hex[:12])
                stage.rename(release)
            except BaseException:
                shutil.rmtree(stage, ignore_errors=True)
                raise
        release.chmod(0o755)
        # Validate the actual uploaded code without access to production storage.
        # No uploaded code is ever executed as root.
        tests = sorted(str(path) for path in (release / "tests").glob("*.test.mjs"))
        if not tests:
            raise RuntimeError("Release contains no tests")
        run("/usr/sbin/runuser", "-u", "nobody", "--", NODE, "--test", *tests,
            cwd=release, env={"PATH": "/opt/alidjone-runtime/bin:/usr/bin:/bin", "TZ": "UTC"})
        activate_release(release, previous, revision)
        print(json.dumps({"deployed": revision, "release": str(release), "previous": str(previous)}))


if __name__ == "__main__":
    main()

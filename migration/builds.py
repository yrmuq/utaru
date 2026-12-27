"""One-time, offline import. Never execute code from a project or a toolchain."""
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile


def directory(path):
    return not path.is_symlink() and path.is_dir() and path.resolve() == path


def regular(path):
    return path.resolve() == path and path.is_file()


def ensure(path, uid=None, mode=0o700):
    if path.is_symlink():
        raise ValueError('Unsafe destination')
    if not path.exists():
        if not directory(path.parent):
            raise ValueError('Invalid parent')
        path.mkdir()
        if uid is not None and os.getuid() == 0:
            os.chown(path, uid, 1000)
        path.chmod(mode)
    if not directory(path):
        raise ValueError('Unsafe directory')
    return path


def same(source, destination):
    # Check file contents, relative names, types and link destinations, not timestamps.
    with subprocess.Popen(['rsync', '-rlcni', '--delete', '--', str(source) + '/', destination],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as check:
        if check.stdout.read(1):
            check.terminate()
            return False
        return check.wait() == 0


def check_space(source, scratch):
    # Keep room for the account database when data and builds share a filesystem.
    size = subprocess.run(['du', '-sb', '--', source], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=120)
    if int(size.stdout.split(maxsplit=1)[0]) + 128 * 1024**2 > shutil.disk_usage(scratch).free:
        raise OSError('Insufficient free space for a verified copy')


def prefix(path, limit):
    with path.open('rb') as handle:
        return handle.read(limit)


def transfer(source, target, uid, scratch, *, link=False, public=False):
    if not directory(source) or not directory(target.parent):
        return False
    if public and (not target.name or target.name.startswith('.')):
        return False
    if os.path.lexists(target):
        if not public or not directory(target) or not same(source, target):
            return False
    else:
        check_space(source, scratch)
        with tempfile.TemporaryDirectory(dir=scratch) as tmp:
            stage = Path(tmp) / 'data'
            options = ['-rlHt', '--no-specials', '--no-devices']
            if public:
                options += ['--safe-links', '--chmod=Du=rwx,Dgo=rx,Fu=rwX,Fgo=rX']
            else:
                options += ['--chmod=Du=rwx,Fu=rwX,go=']
            if os.getuid() == 0:
                options += ['-og', '--chown=' + str(uid) + ':1000']
            subprocess.run(['rsync', *options, '--', str(source) + '/', stage], check=True, stderr=subprocess.DEVNULL)
            if not same(source, stage):
                raise ValueError('Incomplete copy')
            if not public:
                stage.chmod(0o700)
            if os.path.lexists(target):
                return False
            stage.rename(target)
    # Replacing a toolchain with a link preserves existing rustup and SDK paths.
    if link:
        with tempfile.TemporaryDirectory(dir=source.parent) as tmp:
            old = Path(tmp) / 'original'
            source.rename(old)
            try:
                source.symlink_to(target, target_is_directory=True)
            except BaseException:
                old.rename(source)
                raise
    else:
        shutil.rmtree(source)
    return True


def ignored(repo, relative, uid):
    if not directory(repo / '.git'):
        return False
    # Never trust local hooks, filesystem monitors or user Git configuration.
    git = ['git', '-c', 'safe.directory=' + str(repo), '-c', 'core.fsmonitor=false',
           '-c', 'core.hooksPath=/dev/null', '-C', repo]
    opts = dict(env={'PATH': '/usr/bin:/bin', 'GIT_CONFIG_NOSYSTEM': '1', 'HOME': '/nonexistent',
                     'GIT_OPTIONAL_LOCKS': '0'}, capture_output=True, timeout=30)
    if os.getuid() == 0:
        opts.update(user=uid, group=1000, extra_groups=[])
    tracked = subprocess.run([*git, 'ls-files', '--', relative], **opts)
    return (tracked.returncode == 0 and not tracked.stdout and
            subprocess.run([*git, 'check-ignore', '-q', '--', relative], **opts).returncode == 0)


def candidates(repo, uid):
    cargo = repo / 'target'
    if (regular(repo / 'Cargo.toml') and directory(cargo) and regular(cargo / 'CACHEDIR.TAG')
            and regular(cargo / '.rustc_info.json') and prefix(cargo / 'CACHEDIR.TAG', 43)
            == b'Signature: 8a477f597d28d172789f06886806bc55'
            and set(os.listdir(cargo)) <= {'debug', 'release', 'tmp', 'CACHEDIR.TAG', '.rustc_info.json',
                                           '.future-incompat-report.json'}
            and any(regular(cargo / d / '.cargo-lock') and directory(cargo / d / 'build') for d in ('debug', 'release'))
            and ignored(repo, 'target', uid)):
        yield cargo, 'cargo'
    app = repo / 'app/build'
    if (directory(app) and any(regular(repo / 'app' / name) for name in ['build.gradle', 'build.gradle.kts'])
            and directory(app / 'intermediates') and directory(app / 'outputs')
            and all(name in {'generated', 'intermediates', 'kotlin', 'kspCaches', 'outputs', 'reports',
                             'test-results', 'tmp'} or re.fullmatch(r'\d+_\d+\.compiler\.options', name)
                    for name in os.listdir(app)) and ignored(repo, 'app/build', uid)):
        yield app, 'gradle'


def import_project(project, uid, apps, scratch):
    if not directory(project):
        return
    repos = [project] if directory(project / '.git') else [
        sub for sub in project.iterdir() if not sub.name.startswith('.') and directory(sub) and directory(sub / '.git')]
    for repo in repos:
        for source, kind in candidates(repo, uid):
            # Leave mixed output (including nested checkouts and databases) alone.
            if not clean_tree(source):
                continue
            parent = ensure(apps / project.name, mode=0o711)
            area = ensure(parent / str(uid), uid)
            name = '_root' if repo == project else repo.name
            dest = ensure(area / kind, uid) / name
            if kind == 'gradle':
                dest = ensure(ensure(dest, uid) / 'app', uid) / 'build'
            lease = parent / ('.active-' + str(uid))
            if lease.is_symlink() or (lease.exists() and not regular(lease)):
                raise ValueError('Unsafe lease')
            if transfer(source, dest, uid, scratch):
                lease.touch()


def clean_tree(root):
    def fail(error):
        raise error
    for parent, dirs, files in os.walk(root, onerror=fail):
        for name in dirs + files:
            if (name in {'.git', '.env', '.ssh', 'PG_VERSION', '.npmrc', 'credentials.toml'}
                    or name.endswith(('.db', '.sqlite', '.sqlite3', '.pem', '.key', '.jks', '.keystore'))):
                return False
            info = os.lstat(os.path.join(parent, name))
            if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode)):
                return False
    return True


def known_tools(home):
    for base in (home / '.rustup/toolchains', home / 's-rust/toolchains'):
        if not directory(base):
            continue
        for path in base.iterdir():
            manifest = path / 'lib/rustlib/multirust-channel-manifest.toml'
            if not directory(path) or not regular(manifest) or not regular(path / 'bin/rustc'):
                continue
            match = re.search(rb'\[pkg\.rust\]\s+version = "([0-9.]+) ', prefix(manifest, 2_000_000))
            if match:
                yield path, 'rust', match[1].decode()
    for path in (home / 'jdk', home / 'android/jdk'):
        if regular(path / 'release') and regular(path / 'bin/java'):
            match = re.search(r'^JAVA_VERSION="([0-9.+_-]+)"', prefix(path / 'release', 65536).decode(), re.M)
            if match:
                yield path, 'java', match[1]
    for base in (home / 'android', home / 'android/sdk', home / 'Android/Sdk'):
        for family in ['build-tools', 'platforms', 'ndk', 'cmdline-tools']:
            if not directory(base / family):
                continue
            for path in (base / family).iterdir():
                if directory(path) and regular(path / 'source.properties'):
                    match = re.search(r'^Pkg\.Revision\s*=\s*([0-9.]+)', prefix(path / 'source.properties', 65536).decode(), re.M)
                    if match and re.fullmatch(r'[A-Za-z0-9_.-]+', path.name):
                        yield path, 'android-' + family, path.name + '-' + match[1]


def migrate(core, builds, tools, projects, profiles, assignments):
    marker = builds / '.imported-v1'
    if marker.exists():
        return
    os.umask(0o022)
    scratch = ensure(builds / '.migration')
    publishers = ensure(tools / '.migration')
    failed = False
    for profile in profiles:
        uid, folder = profile['uid'], profile['folder']
        if not re.fullmatch(r'(?:agy|codex)-[1-9]\d*', folder) or not 20001 <= uid <= 59999:
            continue
        home = core / folder
        if not directory(home):
            continue
        try:
            for src, kind, leaf in [('.npm/_cacache', 'npm', '_cacache'), ('.cargo/registry', 'cargo', 'registry'),
                                    ('.cache/uv', 'uv', ''), ('.cache/pip', 'pip', ''),
                                    ('.gradle/caches', 'gradle', 'caches'), ('.gradle/wrapper', 'gradle', 'wrapper')]:
                if not directory(home / src):
                    continue
                dest = ensure(builds / 'cache' / kind, mode=0o711) / str(uid)
                if leaf:
                    dest = ensure(dest, uid) / leaf
                transfer(home / src, dest, uid, scratch, link=True)
            for source, tool, version in known_tools(home):
                if clean_tree(source):
                    dest = ensure(tools / tool, 65534, 0o755) / version
                    transfer(source, dest, 65534, publishers, public=True, link=True)
        except (OSError, ValueError, subprocess.SubprocessError):
            failed = True
    for name, uid in assignments.items():
        if not name or name.startswith('.') or '/' in name or uid not in [p['uid'] for p in profiles]:
            continue
        try:
            import_project(projects / name, uid, builds / 'apps', scratch)
        except (OSError, ValueError, subprocess.SubprocessError):
            failed = True
    if failed:
        raise RuntimeError('One or more imports failed')
    marker.touch()


if __name__ == '__main__':
    data = json.load(sys.stdin)
    migrate(Path('/core'), Path('/builds'), Path('/utilities/versions'), Path('/projects'),
            data['profiles'], data['assignments'])

"""Identify private Rust and release outputs in explicitly named Git scratch directories."""
import os
import re
import stat


_RUST = re.compile(r'rust\.[A-Za-z0-9]{6,12}')
_RELEASE = re.compile(r'(?:dev-[0-9a-f]{7,40}|v\d+\.\d+\.\d+-(?:verified|artifacts|draft)|flatpak-draft|elf)'
                      r'\.[A-Za-z0-9]{6}')
_TAG = b'Signature: 8a477f597d28d172789f06886806bc55'


def _directory(path):
    return not path.is_symlink() and path.is_dir()


def _file(path):
    return not path.is_symlink() and path.is_file() and path.stat().st_nlink == 1


def _tree(root, *, bundle=False):
    # Neither a link into Git metadata nor an external hard link belongs in a recovered tree.
    pending = [root]
    device = root.lstat().st_dev
    while pending:
        with os.scandir(pending.pop()) as children:
            for entry in children:
                name = entry.name.casefold()
                if ('.env' in name or name in {'.git', '.ssh', 'pg_version', '.npmrc', 'credentials.toml'}
                        or name.endswith(('.db', '.sqlite', '.sqlite3', '.pem', '.key', '.jks', '.keystore'))):
                    return False
                info = entry.stat(follow_symlinks=False)
                if info.st_dev != device:
                    return False
                if stat.S_ISDIR(info.st_mode):
                    pending.append(entry.path)
                elif bundle and stat.S_ISLNK(info.st_mode) and info.st_nlink == 1:
                    # The shared package check also verifies the resolved link chain.
                    target = os.readlink(entry.path)
                    if os.path.isabs(target) or '.env' in target.casefold():
                        return False
                    destination = os.path.normpath(os.path.join(os.path.dirname(entry.path), target))
                    if os.path.commonpath([root, destination]) != os.fspath(root):
                        return False
                elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    return False
    return True


def _starts_with(path, signature):
    if not _file(path):
        return False
    with path.open('rb') as handle:
        return handle.read(len(signature)) == signature


def _target(path):
    allowed = {'CACHEDIR.TAG', '.rustc_info.json', '.future-incompat-report.json', 'debug', 'release', 'tmp'}
    if not (_directory(path) and set(os.listdir(path)) <= allowed and _starts_with(path / 'CACHEDIR.TAG', _TAG)
            and _file(path / '.rustc_info.json') and _tree(path)):
        return False
    return any((path / profile / '.cargo-lock').is_file() and (path / profile / 'build').is_dir()
               for profile in ('debug', 'release'))


def _appimage(path):
    if not _file(path):
        return False
    with path.open('rb') as binary:
        header = binary.read(11)
    return header.startswith(b'\x7fELF') and header[8:11] == b'AI\x02'


def _packaged(artifact):
    if not (_directory(artifact) and set(os.listdir(artifact)) == {'target', 'dist'} and _tree(artifact)):
        return False
    name = artifact.parent.name.rsplit('-rust.', 1)[0]
    target, dist = artifact / 'target', artifact / 'dist'
    program = name + '-tools'
    if not (dist.is_dir() and target.is_dir() and set(os.listdir(target)) == {'debug'}
            and (target / 'debug').is_dir() and set(os.listdir(target / 'debug')) == {program}
            and _starts_with(target / 'debug' / program, b'\x7fELF')):
        return False
    for arch in ('x86_64', 'aarch64'):
        image = f'{name}-{arch}.AppImage'
        if set(os.listdir(dist)) == {image, image + '.sha256'} and _file(dist / (image + '.sha256')):
            return _appimage(dist / image)
    return False


def _outputs(stage):
    if _target(stage / 'target'):
        yield 'cargo', stage / 'target'
    artifact = stage / 'artifact'
    if _packaged(artifact):
        yield 'appimage', artifact
    elif _directory(artifact) and not os.path.lexists(artifact / '.git') and _target(artifact / 'target'):
        yield 'cargo', artifact / 'target'
    registry = stage / 'cargo/registry'
    if (_directory(registry) and set(os.listdir(registry)) == {'CACHEDIR.TAG', 'cache', 'index', 'src'}
            and _starts_with(registry / 'CACHEDIR.TAG', _TAG) and _tree(registry)
            and all((registry / part).is_dir() for part in ('cache', 'index', 'src'))):
        yield 'cache', registry
    toolchains = stage / 'rustup/toolchains'
    for tool in toolchains.iterdir():
        if ('.env' not in tool.name.casefold() and re.fullmatch(r'[\w.+-]+-unknown-linux-(?:gnu|musl)', tool.name)
                and _directory(tool) and _tree(tool) and (tool / 'bin/rustc').is_file()
                and (tool / 'lib/rustlib/multirust-channel-manifest.toml').is_file()):
            yield 'tools', tool
    installer = stage / 'rustup-init'
    if _starts_with(installer, b'\x7fELF') and installer.stat().st_mode & 0o111:
        yield 'cache', installer


def _release_files(folder, packaged_app):
    if not _directory(folder) or os.path.lexists(folder / '.git'):
        return
    for path in folder.iterdir():
        if path.name.startswith('.') or '.env' in path.name.casefold():
            continue
        if path.suffix == '.AppImage' and _appimage(path):
            yield 'appimage', path
        elif path.suffix == '.flatpak' and _starts_with(path, b'flatpak\0'):
            yield 'app', path
        elif (path.name == 'squashfs-root' and packaged_app and _directory(path)
              and _tree(path, bundle=True) and packaged_app(path)):
            yield 'appimage', path


def candidates(project, packaged_app=None):
    """Yield (kind, source) for the offline importer's verified, per-project linked transfers."""
    if '.env' in os.fspath(project).casefold() or not _directory(project):
        return
    for repo in [project, *(p for p in project.iterdir()
                            if not p.name.startswith('.') and '.env' not in p.name.casefold() and _directory(p))]:
        if repo.name.startswith('utaru-'):
            continue
        git = repo / '.git'
        if not (_directory(git) and _file(git / 'HEAD') and _directory(git / 'objects') and _directory(git / 'refs')):
            continue
        for stage in git.iterdir():
            if '.env' in stage.name.casefold() or not stage.name.startswith(repo.name + '-'):
                continue
            suffix = stage.name[len(repo.name) + 1:]
            if not (_RUST.fullmatch(suffix) or _RELEASE.fullmatch(suffix) or suffix == 'release-check'):
                continue
            if not _directory(stage) or os.path.lexists(stage / '.git'):
                continue
            if suffix == 'release-check':
                for part in ('before', 'after'):
                    yield from _release_files(stage / part, packaged_app)
            elif _RELEASE.fullmatch(suffix):
                yield from _release_files(stage, packaged_app)
            elif (_file(stage / 'Cargo.toml') and _file(stage / 'Cargo.lock')
                    and _directory(stage / 'cargo') and _directory(stage / 'rustup')
                    and _directory(stage / 'rustup/toolchains')):
                yield from _outputs(stage)

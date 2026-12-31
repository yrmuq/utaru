"""Separate past tool requests from current project pins, links and live use."""
import json
import os
from pathlib import Path
import re
import tomllib
import uuid

from maintenance import directory, erase, lock, measure, permitted, regular, subdirs

COMPONENT = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.+-]{0,119}')
ALIASES = {'jdk': 'java', 'nodejs': 'node', 'rustc': 'rust'}


def matches(name, version, tool, pin):
    family = ALIASES.get(name.lower(), name.lower()).replace('android ', 'android-')
    if ALIASES.get(tool, tool) != family:
        return False
    if version == pin:
        return True
    version = version.split('-import-', 1)[0]
    if family in ('rust', 'java', 'node', 'android-build-tools', 'android-platforms', 'android-ndk'):
        version = version.removeprefix('android-').split('-', 1)[0]
        pin = pin.removeprefix('android-').removeprefix('v')
    return version == pin or version.startswith(pin + '.')


def text(path):
    if regular(path) and path.stat().st_size <= 256 * 1024:
        return path.read_text(errors='replace')
    return ''


def project_hints(opts):
    pins = {}
    recovered = {}
    projects = Path(opts['projects'])
    for project in subdirs(projects):
        if project.name.startswith('.'):
            continue
        marker = Path(opts['root']) / 'apps' / project.name / '.recovery-id'
        key = text(marker)
        if re.fullmatch('[a-f0-9]{32}', key):
            recovered[key] = project.name
        def pin(name, version):
            if version and COMPONENT.fullmatch(version):
                pins.setdefault((name.lower(), version), set()).add(project.name)
        for repo in [project, *(d for d in subdirs(project) if not d.name.startswith('.'))]:
            for line in text(repo / '.tool-versions').splitlines():
                parts = line.split('#', 1)[0].split()
                for version in parts[1:]:
                    pin(parts[0], version)
            for filename in ('mise.toml', '.mise.toml'):
                try:
                    tools = tomllib.loads(text(repo / filename)).get('tools', {})
                except ValueError:
                    continue
                if isinstance(tools, dict):
                    for name, spec in tools.items():
                        for item in spec if isinstance(spec, list) else [spec]:
                            version = item.get('version') if isinstance(item, dict) else item
                            if isinstance(version, str):
                                pin(name, version)
            for tool, filename in [('java', '.java-version'), ('rust', 'rust-toolchain'), ('node', '.node-version')]:
                pin(tool, text(repo / filename).strip())
            rust = text(repo / 'rust-toolchain.toml')
            match = re.search(r'''(?m)^\s*channel\s*=\s*["']([^"']+)''', rust)
            if match:
                pin('rust', match[1])
            gradle = text(repo / 'gradle/wrapper/gradle-wrapper.properties')
            match = re.search(r'gradle-([0-9.]+)-(?:bin|all)\.zip', gradle)
            if match:
                pin('gradle', match[1])
            for filename in ('Makefile', '.cargo/config.toml', 'gradle.properties', 'build.gradle', 'build.gradle.kts',
                             'app/build.gradle', 'app/build.gradle.kts'):
                config = text(repo / filename)
                for tool, number in re.findall(r'/utilities/versions/([\w.+-]+)/([\w.+-]+)', config):
                    pin(tool, number)
                if '.gradle' not in filename:
                    continue
                for field, tool in [('compileSdk(?:Version)?', 'android-platforms'),
                                    ('buildToolsVersion', 'android-build-tools'), ('ndkVersion', 'android-ndk')]:
                    for number in re.findall(r'''\b''' + field + r'''[\s=(]+["']?(?:android-)?([0-9.]+)''', config):
                        pin(tool, number)
    return pins, recovered


def identify(path):
    if regular(path / 'bin/java') and regular(path / 'release'):
        match = re.search(r'JAVA_VERSION="([0-9.+_-]+)"', text(path / 'release'))
        return 'Java', match[1] if match else path.name
    elif regular(path / 'bin/gradle'):
        jar = next((p for p in (path / 'lib').glob('gradle-launcher-*.jar') if permitted(p.name)), None)
        return 'Gradle', jar.stem[16:] if jar else path.name
    elif regular(path / 'bin/rustc'):
        return 'Rust', path.name
    elif regular(path / 'bin/pg_ctl') and regular(path / 'bin/postgres'):
        return 'PostgreSQL', '—'
    elif regular(path / 'bin/cargo-audit'):
        return 'cargo-audit', '—'
    elif path.name == 'ktfmt' and regular(path / 'ktfmt.jar'):
        return 'ktfmt', '—'
    elif regular(path / 'source.properties'):
        return 'Android ' + path.parent.name, path.name
    elif path.name in ('libs', 'pwlibs') and directory(path / 'usr/lib'):
        return path.parent.name, path.name


def migrated(path, depth=0):
    if depth > 7:
        return
    identity = identify(path)
    if identity:
        yield path, *identity
    else:
        for folder in subdirs(path):
            yield from migrated(folder, depth + 1)


def installations(base, recovered):
    for family in subdirs(base):
        if family.name in ('.accounts', '.recovered'):
            for owner in subdirs(family):
                name = recovered.get(owner.name) if family.name == '.recovered' else None
                for path, label, version in migrated(owner):
                    yield path, label, version, name, False
        elif COMPONENT.fullmatch(family.name):
            for path in subdirs(family):
                if COMPONENT.fullmatch(path.name):
                    # An installer lock distinguishes published versions from links kept by migration.
                    yield path, family.name, path.name, None, regular(family / ('.lock-' + path.name))


def history(path):
    log = path.with_name('.use-' + path.name + '.json')
    if not os.path.lexists(log):
        return {}
    try:
        usage = json.loads(text(log))
        if isinstance(usage, dict) and all(type(t) is int and t > 0 for t in usage.values()):
            return usage
    except (ValueError, AttributeError):
        pass
    return None


def links(folder, fd):
    """Read directory entries only. Never descend through a link in an account or project."""
    with os.scandir(fd) as entries:
        for item in entries:
            if not permitted(item.name):
                continue
            try:
                if item.is_symlink():
                    dest = os.readlink(item.name, dir_fd=fd)
                    if '.env' not in dest.lower():
                        yield folder / item.name, Path(os.path.normpath(folder / dest))
                elif item.is_dir(follow_symlinks=False):
                    child = os.open(item.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                    try:
                        yield from links(folder / item.name, child)
                    finally:
                        os.close(child)
            except FileNotFoundError:
                continue


def dependencies(opts, base, paths):
    references = {path: set() for path in paths}
    live = set()

    def installation(target):
        while target != base and target.is_relative_to(base):
            if target in references:
                return target
            target = target.parent

    # Keep only the owning account, project or tool in the response.
    roots = [('utilities', base.parent)]
    if opts.get('core'):
        roots.append(('core', Path(opts['core'])))
    roots.append(('projects', Path(opts['projects'])))
    complete = bool(opts.get('core'))
    for label, root in roots:
        try:
            fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                for source, dest in links(root, fd):
                    if not dest.is_relative_to(base):
                        continue
                    path = installation(dest)
                    targets = [path] if path else []
                    if not path and dest.is_relative_to(base / '.accounts'):
                        targets = [p for p in references if p.is_relative_to(dest)]
                    owner = source.relative_to(root).parts[0]
                    if source.is_relative_to(base):
                        family, *rest = source.relative_to(base).parts
                        if rest and not family.startswith('.'):
                            owner = 'versions/' + family + '/' + rest[0]
                    for target in targets:
                        if not source.is_relative_to(target):
                            references[target].add('/' + label + '/' + owner)
            finally:
                os.close(fd)
        except (OSError, RecursionError):
            complete = False

    # Also catch direct invocations that did not request the tool through the publisher.
    for pid in os.listdir('/proc'):
        if not pid.isdecimal():
            continue
        process = Path('/proc') / pid
        handles = [process / 'exe', process / 'cwd']
        try:
            handles.extend(process / 'fd' / n for n in os.listdir(process / 'fd') if n.isdecimal())
        except OSError:
            pass
        for handle in handles:
            try:
                dest = os.readlink(handle)
            except OSError:
                continue
            if dest.startswith(str(base) + '/'):
                path = installation(Path(dest))
                if path:
                    live.add(path)
    return references, live, complete


def inventory(opts):
    base = Path(opts['utilities']) / 'versions'
    pins, recovered = project_hints(opts)
    requested = opts.get('tool')
    entries = {}
    rows = []
    installs = list(installations(base, recovered))
    if not installs:
        return dict(removed=False) if requested else dict(entries={}, tools=[])
    sources, running, complete = dependencies(opts, base, [row[0] for row in installs])
    for path, name, version, project, published in installs:
        key = str(path.relative_to(base))
        if requested and key != requested['key']:
            continue
        try:
            stats = measure(path, inventory=True)
            if not stats:
                continue
            usage = history(path) if published else {}
            used = usage or {}
            marker = path.with_name('.linked-' + path.name)
            latch = path.with_name('.lock-' + path.name)
            shared = path.parent.parent == base
            # Keep recovered project data and unversioned private bundles out of tool deletion.
            parts = path.relative_to(base).parts
            private = parts[0] == '.accounts' and len(parts) >= 3 and parts[1].isdecimal()
            registered = (published or regular(marker) or bool(identify(path))) if shared else (
                private and version != '—' and path.name not in ('libs', 'pwlibs'))
            unverified = (not complete or not registered or usage is None or
                          (os.path.lexists(marker) and not regular(marker)) or
                          (os.path.lexists(latch) and not published))
            hints = set()
            for (tool, pin), projects in pins.items():
                if matches(name, version, tool, pin):
                    hints.update(projects)
            if project:
                hints.add(project)
            refs = sorted(sources[path])
            busy = (path in running or bool((set(used) | hints).intersection(opts.get('busy', []))) or
                    (private and bool({'*', parts[1]}.intersection(opts.get('busyAccounts', [])))))
            removable = not (unverified or refs or busy or hints)
            stamp = [*map(str, stats), max(used.values(), default=0)]
            if requested:
                if not removable or stamp != requested['stamp']:
                    break
                with lock(latch if published else path.parent) as held:
                    if not held or regular(latch) != published or history(path) != used:
                        break
                    if erase(path, stats):
                        log = path.with_name('.use-' + path.name + '.json')
                        if published and regular(log):
                            log.unlink()
                        if shared and regular(marker):
                            marker.unlink()
                        return dict(removed=True, bytes=stats[0])
                break
            identifier = str(uuid.uuid4())
            entries[identifier] = dict(key=key, stamp=stamp, removable=removable)
            rows.append(dict(id=identifier, name=name, version=version, size=stats[0],
                             used=sorted(used), hints=sorted(hints),
                             account=opts.get('accounts', {}).get(parts[1], parts[1]) if private else None,
                             references=refs, linked=bool(refs) or bool(project), unverified=unverified,
                             lastUsed=stamp[-1], removable=removable, busy=busy))
        except (OSError, ValueError):
            continue
    if requested:
        return dict(removed=False)
    return dict(entries=entries, tools=sorted(rows, key=lambda row: (-row['size'], row['name'].lower(), row['version'])))

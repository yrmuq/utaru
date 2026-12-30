"""Report confirmed tool requests separately from project configuration hints."""
import json
import os
from pathlib import Path
import re
import uuid

from maintenance import directory, erase, lock, measure, permitted, regular, subdirs

COMPONENT = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.+-]{0,119}')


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
        for repo in [project, *(d for d in subdirs(project) if not d.name.startswith('.') and (d / '.git').exists())]:
            for line in text(repo / '.tool-versions').splitlines():
                parts = line.split('#', 1)[0].split()
                if len(parts) >= 2:
                    pin(parts[0], parts[1])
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
    return pins, recovered


def migrated(path, depth=0):
    if depth > 7:
        return
    if regular(path / 'bin/java') and regular(path / 'release'):
        match = re.search(r'JAVA_VERSION="([0-9.+_-]+)"', text(path / 'release'))
        yield path, 'Java', match[1] if match else path.name
    elif regular(path / 'bin/gradle'):
        jar = next((p for p in (path / 'lib').glob('gradle-launcher-*.jar') if permitted(p.name)), None)
        yield path, 'Gradle', jar.stem[16:] if jar else path.name
    elif regular(path / 'bin/rustc'):
        yield path, 'Rust', path.name
    elif regular(path / 'bin/pg_ctl') and regular(path / 'bin/postgres'):
        yield path, 'PostgreSQL', '—'
    elif regular(path / 'bin/cargo-audit'):
        yield path, 'cargo-audit', '—'
    elif path.name == 'ktfmt' and regular(path / 'ktfmt.jar'):
        yield path, 'ktfmt', '—'
    elif regular(path / 'source.properties'):
        yield path, 'Android ' + path.parent.name, path.name
    elif path.name in ('libs', 'pwlibs') and directory(path / 'usr/lib'):
        yield path, path.parent.name, path.name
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
    try:
        usage = json.loads(text(path.with_name('.use-' + path.name + '.json')))
        return {p: t for p, t in usage.items() if isinstance(t, int) and t > 0}
    except (ValueError, AttributeError):
        return {}


def inventory(opts):
    base = Path(opts['utilities']) / 'versions'
    pins, recovered = project_hints(opts)
    requested = opts.get('tool')
    entries = {}
    rows = []
    for path, name, version, project, published in installations(base, recovered):
        key = str(path.relative_to(base))
        if requested and key != requested['key']:
            continue
        try:
            stats = measure(path, inventory=True)
            if not stats:
                continue
            used = history(path) if published else {}
            linked = not published or os.path.lexists(path.with_name('.linked-' + path.name))
            number = version.split('-import-', 1)[0]
            hints = set()
            for (tool, pin), projects in pins.items():
                if tool == name.lower() and (pin == number or number.startswith(pin + '.')):
                    hints.update(projects)
            if project:
                hints.add(project)
            busy = bool((set(used) | hints).intersection(opts.get('busy', [])))
            removable = not linked and not busy and not hints
            stamp = [*map(str, stats), max(used.values(), default=0)]
            if requested:
                if not removable or stamp != requested['stamp']:
                    break
                with lock(path.with_name('.lock-' + path.name)) as held:
                    if held and history(path) == used and erase(path, stats):
                        log = path.with_name('.use-' + path.name + '.json')
                        if regular(log):
                            log.unlink()
                        return dict(removed=True, bytes=stats[0])
                break
            identifier = str(uuid.uuid4())
            entries[identifier] = dict(key=key, stamp=stamp, removable=removable)
            rows.append(dict(id=identifier, name=name, version=version, size=stats[0],
                             used=sorted(used), hints=sorted(hints - set(used)), linked=linked,
                             lastUsed=stamp[-1], removable=removable, busy=busy))
        except (OSError, ValueError):
            continue
    if requested:
        return dict(removed=False)
    return dict(entries=entries, tools=sorted(rows, key=lambda row: (row['name'].lower(), row['version'])))

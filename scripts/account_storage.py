"""Separate personal provider data from chat history before an account starts."""
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile


VAULT = '/opt/utaru/scripts/agent-skills/utaru-vault'
SYSTEM = '/core/cli/codex/.utaru-builtins/skills/.system'
CHAT = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', re.I)
# Only loose text in the provider's per-conversation scratch area is disposable.
PROJECT_TEXT = {'readme.md', 'readme.txt', 'agents.md', 'license.md', 'license.txt',
                'requirements.txt', 'cmakelists.txt', 'contributing.md', 'changelog.md'}


def draft_name(name):
    name = name.casefold()
    return not name.startswith('.') and name.endswith(('.md', '.txt')) and name not in PROJECT_TEXT


def mounts():
    for line in Path('/proc/self/mountinfo').read_text(errors='replace').splitlines():
        yield Path(re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), line.split(' ')[4]))


def real_dir(path):
    return not path.is_symlink() and path.is_dir() and path.resolve() == path


def tracked_drafts(home, chat, previous=None):
    """Record existing drafts or remove only drafts created since this turn began."""
    if not real_dir(home):
        return
    if not isinstance(chat, str) or not CHAT.fullmatch(chat):
        return
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
    # Accounts can traverse /core but cannot list other account folders.
    fd = os.open(home.parent, flags | os.O_PATH)
    try:
        def mount_id(handle):
            return next(line for line in Path(f'/proc/self/fdinfo/{handle}').read_text().splitlines()
                        if line.startswith('mnt_id:'))

        root_mount = mount_id(fd)
        for part in (home.name, '.gemini', 'antigravity-cli', 'brain', chat, 'scratch'):
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
            if mount_id(fd) != root_mount:
                return
        names = os.listdir(fd)
        if '.git' in names:
            return
        drafts = [name for name in names if draft_name(name)]
        if previous is None:
            return drafts
        for name in drafts:
            if name in previous:
                continue
            entry = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if stat.S_ISREG(entry.st_mode) and entry.st_uid == os.getuid() and entry.st_nlink == 1:
                os.unlink(name, dir_fd=fd)
    except FileNotFoundError:
        return []
    except (OSError, StopIteration):
        # A missing, mounted or inaccessible scratch directory must never block the Stop event.
        return
    finally:
        os.close(fd)


def prepare(core, folder, uid):
    """Prepare the account before login, without creating an archive of personal data."""
    if not re.fullmatch(r'(?:agy|codex|grok)-[1-9]\d*', folder) or not 20001 <= uid <= 59999:
        raise ValueError('Invalid account')
    home = core / folder
    if not real_dir(home) or not real_dir(core):
        raise ValueError('Invalid account directory')
    mounted = {p for p in mounts() if p == home or home in p.parents}
    if home in mounted:
        raise ValueError('Unexpected account mount')
    counts = dict(skills=0, memory=0, scratch=0, other=0)

    def external(path):
        return any(path == p or p in path.parents or path in p.parents for p in mounted)

    def remove_entry(path, kind):
        # Called offline, only for entries in managed personal skill and memory directories.
        if external(path):
            raise ValueError('Externally mounted account data')
        if stat.S_ISDIR(path.lstat().st_mode):
            shutil.rmtree(path)
        else:
            path.unlink()  # Never follow a link to a shared skill or another account.
        counts[kind] += 1

    def account_dir(relative):
        current = home
        for part in Path(relative).parts:
            current /= part
            if current in mounted or current.is_symlink():
                raise ValueError('Unsafe account path')
            if not current.exists():
                current.mkdir(mode=0o700)
                if os.getuid() == 0:
                    os.chown(current, uid, 1000)
            if not real_dir(current):
                raise ValueError('Invalid account path')
        return current

    def lock(relative, kind, links=None):
        links = links or {}
        path = home / relative
        account_dir(Path(relative).parent)
        if external(path):
            raise ValueError('Unexpected mount in managed directory')
        if path.is_symlink():
            path.unlink()
            counts['other'] += 1
        path.mkdir(mode=0o700, exist_ok=True)
        if os.getuid() == 0:
            os.chown(path, 0, 0)
        path.chmod(0o700)
        for item in path.iterdir():
            if item.is_symlink() and str(item.readlink()) == links.get(item.name):
                continue
            if item.name in links and not item.is_symlink():
                # Only replace the provider's generated cache when its replacement is available.
                marker = '.codex-system-skills.marker'
                if item.name != '.system' or not (item / marker).is_file():
                    raise ValueError('Unexpected entry at a reserved skill path')
                if not (Path(SYSTEM) / marker).is_file():
                    continue
            remove_entry(item, 'other' if item.name in links else kind)
        for name, target in links.items():
            if not os.path.lexists(path / name):
                (path / name).symlink_to(target, target_is_directory=True)
        path.chmod(0o555)

    def prepare_manifest():
        path = home / '.gemini/config/skills.json'
        if external(path):
            raise ValueError('Unexpected skills manifest mount')
        if not os.path.lexists(path):
            return
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink != 1):
            path.unlink()
            counts['other'] += 1
            return
        if not stat.S_ISREG(info.st_mode) or info.st_size > 1024 * 1024:
            raise ValueError('Unexpected skills manifest')
        settings = json.loads(path.read_bytes())
        if not isinstance(settings, dict):
            raise ValueError('Invalid skills manifest')
        entries = [{'path': '/skills'}, {'path': str(Path(VAULT).parent)}]
        if settings.get('entries') != entries:
            counts['other'] += 1
            settings['entries'] = entries
            with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as pending:
                json.dump(settings, pending, ensure_ascii=False)
                if os.getuid() == 0:
                    os.fchown(pending.fileno(), uid, 1000)
            os.replace(pending.name, path)

    lock('.agents/skills', 'skills')
    if folder.startswith('grok-'):
        lock('.grok/skills', 'skills', {'utaru-vault': VAULT})
    elif folder.startswith('codex-'):
        lock('.codex/skills', 'skills', {'.system': SYSTEM, 'utaru-vault': VAULT})
        lock('.codex/memories', 'memory')
    else:
        for directory in ('.gemini/skills', '.gemini/config/skills', '.gemini/antigravity-cli/skills'):
            lock(directory, 'skills')
        lock('.gemini/antigravity-cli/memory', 'memory')
        prepare_manifest()
        brain = home / '.gemini/antigravity-cli/brain'
        # Also catch drafts from a stopped container that never received a completion event.
        account_uid = uid if os.getuid() == 0 else os.getuid()
        if brain not in mounted and real_dir(brain):
            for chat in brain.iterdir():
                if not CHAT.fullmatch(chat.name) or chat in mounted or not real_dir(chat):
                    continue
                scratch = chat / 'scratch'
                if external(scratch) or not real_dir(scratch) or os.path.lexists(scratch / '.git'):
                    continue
                for file in scratch.iterdir():
                    if not draft_name(file.name):
                        continue
                    info = file.lstat()
                    if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == account_uid:
                        file.unlink()
                        counts['scratch'] += 1
    return counts


if __name__ == '__main__':
    print(json.dumps(prepare(Path('/core'), sys.argv[1], int(sys.argv[2]))))

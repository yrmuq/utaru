from pathlib import Path
import json
import os
import stat
import runpy
import sys
import tempfile
from unittest.mock import patch
import uuid

from scripts import account_storage as storage


def put(path, content='preserved'):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    path.chmod(0o644)
    return path


def guarded(path):
    assert stat.S_IMODE(path.stat().st_mode) == 0o555
    if os.getuid() != 0:
        try:
            (path / 'new').mkdir()
        except PermissionError:
            return
        raise AssertionError('The account can install a personal skill')


with tempfile.TemporaryDirectory() as test:
    base = Path(test).resolve()
    core = base / 'core'
    review = core / '.personal-review'
    codex = core / 'codex-1'
    agy = core / 'agy-1'
    shared = base / 'shared'
    public = put(shared / 'public/demo/notes.md')
    private = put(shared / 'private/demo/draft.txt')
    history = put(codex / '.codex/sessions/log.jsonl')
    login = put(codex / '.codex/auth.json')
    plugin = put(codex / '.codex/plugins/cache/official/SKILL.md')
    put(codex / '.codex/skills/extra/SKILL.md').parent.chmod(0o755)
    (codex / '.codex/skills/extra/shared').symlink_to(public.parent)
    put(codex / '.codex/memories/MEMORY.md')
    (codex / '.agents').mkdir()
    (codex / '.agents/skills').symlink_to(private.parent)
    (codex / '.codex/skills/foreign').symlink_to(public.parent)
    assert storage.prepare(core, 'codex-1', 20001) == dict(skills=2, memory=1, scratch=0, other=1)
    for name in ['.codex/skills', '.agents/skills', '.codex/memories']:
        guarded(codex / name)
    assert str((codex / '.codex/skills/.system').readlink()) == storage.SYSTEM
    assert str((codex / '.codex/skills/utaru-vault').readlink()) == storage.VAULT
    assert not (codex / '.codex/skills/extra').exists()
    assert not list((codex / '.codex/memories').iterdir())
    assert not (codex / '.codex/skills/foreign').is_symlink()
    assert not review.exists()
    assert not any(storage.prepare(core, 'codex-1', 20001).values())
    assert not review.exists()

    chat, other = str(uuid.uuid4()), str(uuid.uuid4())
    brain = agy / '.gemini/antigravity-cli/brain'
    scratch = brain / chat / 'scratch'
    put(agy / '.gemini/config/skills/personal/SKILL.md').parent.chmod(0o755)
    put(agy / '.gemini/antigravity-cli/memory/personal.md')
    manifest = put(agy / '.gemini/config/skills.json', '{"entries":[{"path":"/old"}],"other":true}')
    bundled = put(agy / '.gemini/antigravity-cli/builtin/skills/official/SKILL.md')
    conversation = put(agy / '.gemini/antigravity-cli/conversations/saved.pb')
    upload = put(brain / chat / '.user_uploaded/notes.md')
    output = put(brain / chat / '.system_generated/steps/1/output.txt')
    repo = put(scratch / 'source/notes.md')
    source = put(scratch / 'test.py')
    def draft(name):
        file = put(scratch / name)
        if os.getuid() == 0:
            os.chown(file, 20002, 1000)
        return file

    old = [draft(name) for name in ('notes.md', 'tool-details.txt', 'v0.1.0-notes.md', 'tool-README.md')]
    worktree = brain / str(uuid.uuid4()) / 'scratch'
    put(worktree / '.git/HEAD')
    project_notes = put(worktree / 'notes.md')
    if os.getuid() == 0:
        os.chown(project_notes, 20002, 1000)
    os.link(private, scratch / 'linked.txt')
    original = {f: f.stat() for f in [private, public]}
    (scratch / 'memo.txt').symlink_to(public)
    (brain / other).mkdir()
    (brain / other / 'scratch').symlink_to(private.parent)
    assert storage.prepare(core, 'agy-1', 20002) == dict(skills=1, memory=1, scratch=len(old), other=1)
    assert not review.exists()
    assert [f.name for f in manifest.parent.iterdir() if f.is_file()] == ['skills.json']
    assert json.loads(manifest.read_text()) == dict(entries=[
        dict(path='/skills'), dict(path='/opt/utaru/scripts/agent-skills')], other=True)
    assert all(not file.exists() for file in old)
    assert not list((agy / '.gemini/config/skills').iterdir())
    assert not list((agy / '.gemini/antigravity-cli/memory').iterdir())
    assert project_notes.exists() and (scratch / 'linked.txt').samefile(private)
    for f, info in original.items():
        assert (f.stat().st_mode, f.stat().st_uid) == (info.st_mode, info.st_uid)
    assert not any(storage.prepare(core, 'agy-1', 20002).values())
    guarded(agy / '.gemini/config/skills')
    existing = draft('draft-old.md')
    core.chmod(0o711)
    previous = storage.tracked_drafts(agy, chat)
    assert set(previous) == {'memo.txt', 'draft-old.md', 'linked.txt'}
    fresh = put(scratch / 'draft-1.txt')
    report = put(scratch / 'tool-highlights.md')
    saved = put(scratch / 'README.md')
    os.link(private, scratch / 'memory.md')
    storage.tracked_drafts(agy, '../private', [])
    storage.tracked_drafts(agy, other, [])
    assert fresh.exists()
    storage.tracked_drafts(agy, chat, previous)
    assert not fresh.exists() and not report.exists() and existing.exists()
    assert (scratch / 'memory.md').exists() and (scratch / 'memo.txt').is_symlink()
    for file in [private, public, login, history, plugin, bundled, conversation, upload, output, source, repo, saved]:
        assert file.read_text() == 'preserved'

    # Exercise the provider hook with its real event order and an isolated runtime.
    runtime = base / 'runtime'
    runtime.mkdir()
    with (patch.dict(os.environ, {'HOME': str(agy)}, clear=True),
          patch.dict(sys.modules, {'account_storage': storage}),
          patch.object(sys, 'argv', ['session-hook.py', 'event', 'shell-idle'])):
        hook = runpy.run_path('scripts/session-hook.py')['handle_drafts']
        for reason in ('USER_CANCELED', 'ERROR', 'OK'):
            hook('PreInvocation', {'invocationNum': 0}, chat, {}, runtime)
            draft = put(scratch / f'draft-{reason}.txt')
            hook('PreInvocation', {'invocationNum': 1}, chat, {}, runtime)
            hook('Stop', {'fullyIdle': False}, chat, {}, runtime)
            hook('Stop', {}, chat, {'decision': 'continue'}, runtime)
            assert draft.exists()
            hook('Stop', {'fullyIdle': True, 'terminationReason': reason}, chat, {}, runtime)
            assert draft.exists() == (reason != 'OK')
            assert existing.exists() and saved.exists()
        assert (scratch / 'draft-USER_CANCELED.txt').exists()
        assert (scratch / 'draft-ERROR.txt').exists()
        assert not list(runtime.iterdir())

    core.chmod(0o700)
    blocked = core / 'agy-2'
    blocked.mkdir()
    (blocked / '.gemini').symlink_to(public.parent)
    try:
        storage.prepare(core, 'agy-2', 20003)
    except ValueError:
        pass
    else:
        raise AssertionError('Linked account parent was accepted')
    assert not (public.parent / 'skills').exists()
    with patch.object(storage, 'mounts', return_value=[scratch]):
        storage.prepare(core, 'agy-1', 20002)
    assert saved.exists() and existing.exists()
    assert storage.prepare(core, 'agy-1', 20002)['scratch'] >= 1
    assert not existing.exists() and saved.exists() and project_notes.exists()
    assert not any(storage.prepare(core, 'agy-1', 20002).values())
    assert not review.exists()
    assert set(core.iterdir()) == {codex, agy, blocked}
    with patch.object(storage, 'mounts', return_value=[agy]):
        try:
            storage.prepare(core, 'agy-1', 20002)
        except ValueError:
            pass
        else:
            raise AssertionError('Mounted account home was accepted')
    assert set(shared.rglob('*')) == {public, private, public.parent, private.parent,
                                      shared / 'public', shared / 'private'}

    # Allow the unprivileged test owner to tear down its own fixtures.
    for path in core.rglob('*'):
        if not path.is_symlink() and path.is_dir():
            path.chmod(0o700)

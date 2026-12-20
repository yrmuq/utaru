"""Manage shared packages relative to an open mount, without following links."""
import base64
import contextlib
import ctypes
import errno
import hashlib
import io
import json
import os
import re
import resource
import runpy
import shutil
import stat
import sys
import time
import uuid
import zipfile

import yaml

LIMIT = 24 * 1024 * 1024
COUNT = 1500
FLAGS = os.O_NONBLOCK | os.O_NOFOLLOW | os.O_RDONLY
TRASH = ".utaru-trash"
TICKET = re.compile(r"[0-9]{10}-[a-f0-9]{32}")
DAY = 86400
KIND, ROOT = sys.argv[1:]
SKILLS = KIND == "skills"
MANIFEST = "SKILL.md" if SKILLS else "plugin.json"


class Invalid(Exception):
    pass


def require(ok, code=662):
    if not ok:
        raise Invalid(code)


def path(value, package=False):
    require(isinstance(value, str) and value and not re.search(r"[\\\x00-\x1f\x7f]", value))
    parts = value.split("/")
    require(len(parts) <= 24 and len(value.encode()) <= 1024)
    for part in parts:
        require(part.strip() and part not in (".", "..", ".git") and len(part.encode()) <= 240
                and not part.startswith(".utaru-"))
    if package:
        require((SKILLS or len(parts) == 1) and not any(p.startswith(".") for p in parts))
    return value


@contextlib.contextmanager
def directory(root, parts, create=False):
    fd = os.dup(root)
    try:
        for part in parts:
            if create:
                try:
                    os.mkdir(part, 0o755, dir_fd=fd)
                except FileExistsError:
                    pass
            child = os.open(part, FLAGS | os.O_DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def read(fd, name, limit):
    with os.fdopen(os.open(name, FLAGS, dir_fd=fd), "rb") as stream:
        meta = os.fstat(stream.fileno())
        require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1)
        data = stream.read(limit + 1)
        require(len(data) <= limit, 663)
        return data


def skill_info(raw):
    header = re.match(rb"\A(?:\xef\xbb\xbf)?---[ \t]*\r?\n(.*?)^---[ \t]*\r?$", raw[:65536], re.M | re.S)
    if not header:
        return None
    try:
        info = yaml.safe_load(header[1])
    except (ValueError, RecursionError, yaml.YAMLError):
        return None
    if isinstance(info, dict) and isinstance(info.get("name"), str) and info["name"].strip():
        name = info["name"].strip()
        if info["name"].isprintable():
            desc = info.get("description")
            return {"name": name, "description": desc[:2000] if isinstance(desc, str) else ""}
    return None


def skill_list(root):
    items = []
    for base, dirs, names, fd in os.fwalk(".", dir_fd=root, follow_symlinks=False):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        if base == ".":
            continue
        key = base[2:]
        if MANIFEST not in names and (dirs or "/" in key):
            continue
        try:
            info = skill_info(read(fd, MANIFEST, LIMIT))
        except (OSError, Invalid):
            info = None
        items.append({"id": key, **(info or {"name": key, "error": "UTR-664"})})
    return sorted(items, key=lambda a: a["name"].casefold())


def encode(data):
    return base64.b64encode(data).decode("ascii")


def snapshot(fd):
    files, size = [], 0
    def fail(error):
        raise error
    for base, dirs, names, current in os.fwalk(".", dir_fd=fd, follow_symlinks=False, onerror=fail):
        for name in sorted(dirs + names):
            key = path(os.path.join(base, name)[2:])
            meta = os.stat(name, dir_fd=current, follow_symlinks=False)
            entry = {"path": key}
            require(len(files) < COUNT, 663)
            if not stat.S_ISDIR(meta.st_mode):
                require(stat.S_ISREG(meta.st_mode))
                data = read(current, name, LIMIT - size)
                size += len(data)
                entry["data"] = encode(data)
                if meta.st_mode & 0o111:
                    entry["executable"] = True
            files.append(entry)
    files.sort(key=lambda f: f["path"])
    version = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()
    return {"files": files, "version": version}


def decode(entries):
    require(isinstance(entries, list) and 0 < len(entries) <= COUNT, 663)
    files, size = {}, 0
    for entry in entries:
        require(isinstance(entry, dict))
        key = path(entry.get("path"))
        require(key not in files)
        data = None
        if "data" in entry:
            require(isinstance(entry["data"], str))
            data = base64.b64decode(entry["data"], validate=True)
            size += len(data)
            require(size <= LIMIT, 663)
        files[key] = (data, entry.get("executable") is True)
    return files


def unpack(data, folder=""):
    result = []
    size = 0
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        require(len(entries) <= 30000, 663)
        for item in entries:
            require(item.orig_filename == item.filename)
            key = path(item.filename.removesuffix("/"))
            if folder:
                _, _, key = key.partition("/")
                if not key.startswith(folder + "/"):
                    continue
                key = key[len(folder) + 1:]
            mode = item.external_attr >> 16
            require(stat.S_IFMT(mode) in (0, stat.S_IFREG, stat.S_IFDIR) and not item.flag_bits & 1, 665)
            require(len(result) < COUNT, 663)
            entry = {"path": key}
            if not item.is_dir():
                require(item.file_size <= LIMIT - size, 663)
                with archive.open(item) as source:
                    raw = source.read(LIMIT - size + 1)
                require(len(raw) == item.file_size, 665)
                size += len(raw)
                entry["data"] = encode(raw)
                if mode & 0o111:
                    entry["executable"] = True
            result.append(entry)
    return result


def pack(files):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
        for key, (data, executable) in files.items():
            entry = zipfile.ZipInfo(key + ("/" if data is None else ""))
            entry.external_attr = (0o40755 if data is None else 0o100755 if executable else 0o100644) << 16
            archive.writestr(entry, data or b"", compress_type=zipfile.ZIP_DEFLATED)
    return {"data": encode(stream.getvalue())}


def validate(fd):
    if SKILLS:
        require(skill_info(read(fd, MANIFEST, LIMIT)), 664)
    else:
        scanner = runpy.run_path(os.path.join(os.path.dirname(__file__), "plugin-index.py"))
        error = scanner["scan"](fd, {})
        if error:
            raise Invalid(int(error[4:]))


def write_tree(fd, files):
    require(MANIFEST in files and files[MANIFEST][0] is not None, 664 if SKILLS else 620)
    for name, (data, executable) in files.items():
        parts = name.split("/")
        if SKILLS:
            require(len(parts) == 1 or parts[-1] != MANIFEST, 670)
        with directory(fd, parts if data is None else parts[:-1], True) as parent:
            if data is not None:
                flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
                with os.fdopen(os.open(parts[-1], flags, 0o755 if executable else 0o644, dir_fd=parent), "wb") as stream:
                    stream.write(data)
    validate(fd)


def move(source, old, target, new, exchange=False):
    # Linux renameat2 exchanges complete directory trees or refuses to replace a concurrent install.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(source, old.encode(), target, new.encode(), 2 if exchange else 1):
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))


def trash_list(root, prune=False):
    result = []
    try:
        with directory(root, [TRASH]) as trash:
            for name in sorted(os.listdir(trash), reverse=True):
                if not TICKET.fullmatch(name):
                    continue
                deleted = int(name[:10])
                with directory(trash, [name]) as fd:
                    if "content" not in os.listdir(fd):
                        continue
                    if deleted + 30 * DAY <= time.time():
                        if prune:
                            shutil.rmtree(name, dir_fd=trash)
                        continue
                    key = path(read(fd, "name", 1024).decode(), True)
                    result.append({"ticket": name, "id": key, "deleted": deleted * 1000})
    except FileNotFoundError:
        pass
    return result


def restore(root, request):
    ticket = request.get("ticket")
    require(isinstance(ticket, str) and TICKET.fullmatch(ticket))
    with directory(root, [TRASH]) as trash, directory(trash, [ticket]) as fd:
        key = path(read(fd, "name", 1024).decode(), True)
        if request["action"] == "restore":
            require(int(ticket[:10]) + 30 * DAY > time.time(), 666)
            parts = key.split("/")
            with directory(root, parts[:-1], True) as parent:
                move(fd, "content", parent, parts[-1])
        shutil.rmtree(ticket, dir_fd=trash)
        return {"id": key}


def manage(root, request):
    action = request["action"]
    if action == "list":
        return {"items": skill_list(root) if SKILLS else [], "readOnly": bool(os.fstatvfs(root).f_flag & os.ST_RDONLY)}
    if action in ("trash", "prune"):
        return {"items": trash_list(root, action == "prune")}
    if action in ("restore", "purge"):
        return restore(root, request)
    if action == "unpack":
        return {"files": unpack(base64.b64decode(request["data"], validate=True), request.get("folder", ""))}
    key = path(request.get("id"), True)
    parts = key.split("/")
    name = parts[-1]
    require(action in ("open", "export", "save", "delete"))
    new = action == "save" and request.get("version") is None
    require(not new or len(parts) == 1)
    with directory(root, parts[:-1]) as parent:
        if not new:
            with directory(parent, [name]) as current:
                if SKILLS and len(parts) > 1:
                    require(MANIFEST in os.listdir(current))
                tree = snapshot(current)
            if action == "export":
                return pack({name + "/" + k: v for k, v in decode(tree["files"]).items()})
            if action == "open":
                return tree
            require(tree["version"] == request.get("version"), 666)
            if SKILLS:
                require(not any(f["path"].endswith("/SKILL.md") for f in tree["files"]), 670)
            del tree
        if action == "delete":
            ticket = str(int(time.time())) + "-" + uuid.uuid4().hex
            with directory(root, [TRASH, ticket], True) as trash:
                with os.fdopen(os.open("name", os.O_CREAT | os.O_WRONLY | os.O_EXCL, 0o600, dir_fd=trash), "wb") as out:
                    out.write(key.encode())
                move(parent, name, trash, "content")
            return {"id": key}
        stage = ".utaru-" + uuid.uuid4().hex
        os.mkdir(stage, 0o755, dir_fd=root)
        try:
            with directory(root, [stage]) as fd:
                write_tree(fd, decode(request.get("files")))
                version = snapshot(fd)["version"]
            move(root, stage, parent, name, not new)
        finally:
            if stage in os.listdir(root):
                shutil.rmtree(stage, dir_fd=root)
        return {"id": key, "version": version}


resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024,) * 2)
os.umask(0o022)
try:
    mount = os.open(ROOT, FLAGS | os.O_DIRECTORY)
    try:
        result = manage(mount, json.load(sys.stdin))
    finally:
        os.close(mount)
except Invalid as exc:
    result = {"error": exc.args[0]}
except (zipfile.BadZipFile, NotImplementedError, RuntimeError):
    result = {"error": 665}
except (KeyError, ValueError, TypeError, OverflowError):
    result = {"error": 662}
except OSError as exc:
    result = {"error": {errno.EROFS: 667, errno.EACCES: 667, errno.EPERM: 667, errno.EEXIST: 666,
                        errno.ENOENT: 666, errno.ENOTDIR: 662, errno.ELOOP: 662}.get(exc.errno, 669)}
print(json.dumps(result, ensure_ascii=False))

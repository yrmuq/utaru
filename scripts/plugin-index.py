"""Read the manifest and Markdown component of each shared plugin without following links."""
import json
import os
import stat
import sys

FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


def read(directory, name, limit):
    with os.fdopen(os.open(name, FLAGS, dir_fd=directory), "rb") as file:
        if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
            raise ValueError()
        data = file.read(limit + 1)
        if len(data) > limit:
            raise OverflowError()
        text = data.decode("utf-8-sig")
        if "\0" in text:
            raise ValueError()
        return text, len(data)


def fail(error):
    raise error


def rules(directory):
    files = []
    size = 0
    for root, dirs, names, fd in os.fwalk("rules", dir_fd=directory, onerror=fail, follow_symlinks=False):
        for name in sorted(names):
            if name.lower().endswith(".md"):
                text, length = read(fd, name, 1048576 - size)
                size += length
                files.append({"path": os.path.join(root, name), "text": text})
    if not any(file["text"].strip() for file in files):
        raise ValueError()
    return sorted(files, key=lambda f: f["path"]), size


def scan(directory, entry):
    try:
        manifest = json.loads(read(directory, "plugin.json", 65536)[0])
        if not isinstance(manifest, dict):
            raise ValueError()
        for key in ("name", "description", "author", "version"):
            value = manifest.get(key, "")
            if key == "author" and isinstance(value, dict):
                value = value.get("name", "")
            if not isinstance(value, str) or (key == "name" and not value.strip()):
                raise ValueError()
            entry[key] = value.strip()
    except (OSError, ValueError, OverflowError, RecursionError):
        return "UTR-620"
    try:
        entry["files"], entry["bytes"] = rules(directory)
    except OverflowError:
        return "UTR-622"
    except (OSError, ValueError, RecursionError):
        return "UTR-621"


plugins = []
with os.scandir(sys.argv[1]) as children:
    for child in sorted(children, key=lambda item: item.name):
        if child.name.startswith(".") or not child.is_dir(follow_symlinks=False):
            continue
        plugin = {"id": child.name}
        try:
            fd = os.open(child.path, FLAGS | os.O_DIRECTORY)
            try:
                plugin["error"] = scan(fd, plugin)
            finally:
                os.close(fd)
        except OSError:
            plugin["error"] = "UTR-620"
        plugins.append(plugin)
print(json.dumps(plugins, ensure_ascii=False))

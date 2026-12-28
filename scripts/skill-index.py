"""Index shared skill names and bounded PNG icons without following links."""
import base64
import json
import os
import re
import stat
import sys

import yaml


def name_at(directory):
    fd = os.open("SKILL.md", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, "rb") as source:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return
        header = re.match(rb"\A(?:\xef\xbb\xbf)?---[ \t]*\r?\n(.*?)^---[ \t]*\r?$",
                          source.read(65536), re.M | re.S)
        if not header:
            return
        metadata = yaml.safe_load(header[1])
        name = metadata.get("name") if isinstance(metadata, dict) else None
        if isinstance(name, str) and name.strip() and name.isprintable():
            return name.strip()


def icon_at(directory, files):
    images = sorted(f for f in files if f.lower().endswith(".png") and not f.startswith("."))
    if not images:
        return
    filename = "icon.png" if "icon.png" in images else images[0]
    try:
        fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, "rb") as source:
            meta = os.fstat(fd)
            if not stat.S_ISREG(meta.st_mode) or meta.st_size > 131072 or meta.st_nlink != 1:
                return
            data = source.read(131073)
            if len(data) > 131072 or not data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"):
                return
            if all(0 < int.from_bytes(data[i:i+4], "big") <= 1024 for i in (16, 20)):
                return "data:image/png;base64," + base64.b64encode(data).decode("ascii")
    except OSError:
        return


icon_budget = 2 * 1024 * 1024
root = sys.argv[1]
skills = []
for path, dirs, files, directory in os.fwalk(root, follow_symlinks=False):
    dirs[:] = [name for name in dirs if not name.startswith(".utaru-")]
    if "SKILL.md" not in files:
        continue
    try:
        name = name_at(directory)
        if name:
            skill = dict(name=name, path=os.path.join(path, "SKILL.md"))
            icon = icon_at(directory, files) if icon_budget else None
            if icon and len(icon) <= icon_budget:
                skill["icon"] = icon
                icon_budget -= len(icon)
            skills.append(skill)
    except (OSError, ValueError, RecursionError, yaml.YAMLError):
        continue
print(json.dumps(sorted(skills, key=lambda skill: (skill["name"].casefold(), skill["path"]))))

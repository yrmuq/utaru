"""Read only shared skill names from bounded YAML front matter."""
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


root = sys.argv[1]
skills = []
for path, dirs, files, directory in os.fwalk(root, follow_symlinks=False):
    dirs[:] = [name for name in dirs if not name.startswith(".utaru-")]
    if "SKILL.md" not in files:
        continue
    try:
        name = name_at(directory)
        if name:
            skills.append(dict(name=name, path=os.path.join(path, "SKILL.md")))
    except (OSError, ValueError, RecursionError, yaml.YAMLError):
        continue
print(json.dumps(sorted(skills, key=lambda skill: (skill["name"].casefold(), skill["path"]))))

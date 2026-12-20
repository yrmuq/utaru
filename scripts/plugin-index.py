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


HOOK_EVENTS = {
    "PreToolUse", "PostToolUse", "SessionStart", "PreInvocation",
    "Stop", "UserPromptSubmit", "PermissionRequest",
}


def read_optional_json(directory, candidates, limit=262144):
    for rel in candidates:
        parts = rel.split("/")
        cur = directory
        opened = []
        try:
            for folder in parts[:-1]:
                cur = os.open(folder, FLAGS | os.O_DIRECTORY, dir_fd=cur)
                opened.append(cur)
            text, _ = read(cur, parts[-1], limit)
            parsed = json.loads(text)
            if isinstance(parsed, dict):
                return rel, parsed
        except (OSError, ValueError, OverflowError, RecursionError):
            continue
        finally:
            for fd in reversed(opened):
                os.close(fd)
    return None, None


PORTABLE_SCHEMA = "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json"
PORTABLE_EVENTS = {"SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"}


def valid_portable(config):
    if set(config) != {"$schema", "hooks"} or not isinstance(config["hooks"], dict):
        return False
    for event, commands in config["hooks"].items():
        if event not in PORTABLE_EVENTS or not isinstance(commands, list) or not commands:
            return False
        for item in commands:
            if not isinstance(item, dict) or set(item) - {"command", "args", "extensions"}:
                return False
            cmd = item.get("command")
            args = item.get("args", [])
            ext = item.get("extensions", {})
            if not isinstance(cmd, str) or not cmd.strip() or "\0" in cmd:
                return False
            if not isinstance(args, list) or not all(isinstance(a, str) and "\0" not in a for a in args):
                return False
            if not isinstance(ext, dict) or not all(isinstance(v, dict) for v in ext.values()):
                return False
    return True


def extract_hooks(raw):
    if not isinstance(raw, dict):
        return {}
    source = raw.get("hooks") if isinstance(raw.get("hooks"), dict) else raw
    result = {}
    for event, entries in source.items():
        if event not in HOOK_EVENTS or not isinstance(entries, list):
            continue
        clean = [item for item in entries if isinstance(item, dict)]
        if clean:
            result[event] = clean
    return result


def extract_mcp(raw):
    if not isinstance(raw, dict):
        return {}
    source = raw.get("mcpServers") if isinstance(raw.get("mcpServers"), dict) else raw
    result = {}
    for name, cfg in source.items():
        if not isinstance(name, str) or not name.strip() or not isinstance(cfg, dict):
            continue
        if isinstance(cfg.get("command"), str) or isinstance(cfg.get("url"), str):
            result[name.strip()[:64]] = cfg
    return result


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

    hooks_file, hooks_raw = read_optional_json(directory, ["hooks.json", "hooks/hooks.json", ".claude-plugin/hooks.json"])
    mcp_file, mcp_raw = read_optional_json(directory, ["mcp.json", ".mcp.json", ".claude-plugin/mcp.json"])
    if hooks_raw and str(hooks_raw.get("$schema", "")).startswith("https://agent-plugins.org/"):
        if hooks_raw["$schema"] != PORTABLE_SCHEMA or not valid_portable(hooks_raw):
            return "UTR-661"
        entry["portableHooks"] = True
    hooks_data = extract_hooks(hooks_raw) if hooks_raw is not None else extract_hooks(manifest.get("hooks"))
    mcp_data = extract_mcp(mcp_raw) if mcp_raw is not None else extract_mcp(manifest.get("mcpServers"))

    try:
        entry["files"], entry["bytes"] = rules(directory)
    except OverflowError:
        return "UTR-622"
    except (OSError, ValueError, RecursionError):
        if hooks_data or mcp_data:
            entry["files"], entry["bytes"] = [], 0
        else:
            return "UTR-621"

    entry["hasHooks"] = bool(hooks_data)
    entry["hookCount"] = sum(len(v) for v in hooks_data.values())
    entry["hasMcp"] = bool(mcp_data)
    entry["mcpNames"] = sorted(mcp_data.keys())
    if hooks_data:
        entry["hooks"] = hooks_data
        entry["hooksFile"] = hooks_file or "plugin.json"
    if mcp_data:
        entry["mcp"] = mcp_data
        entry["mcpFile"] = mcp_file or "plugin.json"


if __name__ == "__main__":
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

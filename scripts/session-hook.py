import fcntl
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import tomllib
from pathlib import Path

SCRIPT = "/opt/utaru/scripts/session-hook.py"
SESSION = re.compile(r"[a-f0-9-]{36}")
CONVERSATION = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", re.I)
SHARED_MCP_SCRIPT = "/opt/utaru/scripts/shared-cli.mjs"
BUILTIN_SKILLS_ROOT = Path("/opt/utaru/scripts/agent-skills")
BUILTIN_VAULT_SKILL = BUILTIN_SKILLS_ROOT / "utaru-vault"


def ensure_vault_skill(provider):
    home = Path.home()
    if provider == "antigravity":
        config = home / ".gemini" / "config"
        manifest = config / "skills.json"
        settings = json.loads(manifest.read_text()) if manifest.exists() else {}
        entries = settings.setdefault("entries", [])
        changed = False
        for root in (Path("/skills"), BUILTIN_SKILLS_ROOT):
            if not any(Path(entry["path"]) == root for entry in entries):
                entries.append({"path": str(root)})
                changed = True
        if changed:
            write_json(manifest, settings)
    else:
        codex_skills = Path(os.environ["CODEX_HOME"]) / "skills"
        codex_skills.mkdir(parents=True, exist_ok=True)
        target = codex_skills / "utaru-vault"
        if BUILTIN_VAULT_SKILL.exists() and not target.exists() and not target.is_symlink():
            target.symlink_to(BUILTIN_VAULT_SKILL)


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as pending:
        json.dump(value, pending, ensure_ascii=False)
    try:
        os.replace(pending.name, path)
    finally:
        if os.path.exists(pending.name):
            os.unlink(pending.name)


def prepare_skills(provider):
    shared = Path("/skills")
    home = Path.home()
    runtime = Path(os.environ["XDG_RUNTIME_DIR"])
    with (runtime / "utaru-config.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if provider == "antigravity":
            config = home / ".gemini" / "config"
            sync_shared_mcp(config)
            old_links = [config / "skills"]
        else:
            # The image exposes /skills through the admin discovery path.
            old_links = [home / ".agents" / "skills", Path(os.environ["CODEX_HOME"]) / "skills"]
        for path in old_links:
            if path.is_symlink() and path.readlink() == shared:
                path.unlink()
        ensure_vault_skill(provider)


def account_orchestrator(values):
    path = Path.home() / ".gemini" / "antigravity-cli" / "settings.json"
    lock_path = Path(os.environ["XDG_RUNTIME_DIR"]) / "agy-settings.lock"
    with lock_path.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        settings = json.loads(path.read_text()) if path.exists() else {}
        if values:
            incoming = json.loads(values[0])
            if incoming is None or incoming == {}:
                settings.pop("orchestrator", None)
            elif isinstance(incoming, dict):
                clean = {}
                for role in ("planner", "executor"):
                    entry = incoming.get(role)
                    if isinstance(entry, dict):
                        role_obj = {}
                        if isinstance(entry.get("model"), str) and entry["model"].strip():
                            role_obj["model"] = entry["model"].strip()[:120]
                        if isinstance(entry.get("effort"), str) and entry["effort"].strip():
                            role_obj["effort"] = entry["effort"].strip()[:32]
                        if role_obj:
                            clean[role] = role_obj
                if clean:
                    settings["orchestrator"] = clean
                else:
                    settings.pop("orchestrator", None)
            write_json(path, settings)
        current = settings.get("orchestrator")
    return current if isinstance(current, dict) else {}


def account_theme(provider, values):
    if provider == "codex":
        path = Path(os.environ["CODEX_HOME"]) / "config.toml"
        settings = tomllib.loads(path.read_text()) if path.exists() else {}
        theme = settings.get("tui", {}).get("theme")
    else:
        path = Path.home() / ".gemini" / "antigravity-cli" / "settings.json"
        lock_path = Path(os.environ["XDG_RUNTIME_DIR"]) / "agy-settings.lock"
        with lock_path.open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            settings = json.loads(path.read_text()) if path.exists() else {}
            previous = settings.get("colorScheme")
            if values:
                theme = json.loads(values[0])
                if theme is None or theme == "terminal":
                    settings.pop("colorScheme", None)
                else:
                    settings["colorScheme"] = theme
                if settings.get("colorScheme") != previous:
                    write_json(path, settings)
            theme = settings.get("colorScheme")
    return theme if isinstance(theme, str) and 0 < len(theme) <= 128 else None


def sync_shared_mcp(config):
    path = config / "mcp_config.json"
    settings = json.loads(path.read_text()) if path.exists() else {}
    entries = settings.get("mcpServers", {})
    updated = {
        key: value for key, value in entries.items()
        if not (key.startswith("utaru-") and isinstance(value, dict)
                and (value.get("args") or [None])[0] == SHARED_MCP_SCRIPT)
    }
    runtime = os.environ.get("UTARU_SHARED_AUTH_DIR") or "/run/utaru/shared-auth"
    mcp_catalog = Path(runtime) / "mcp.json"
    if mcp_catalog.exists():
        for item in json.loads(mcp_catalog.read_text()):
            updated.setdefault("utaru-" + item["name"], {
                "command": "/usr/local/bin/node",
                "args": [SHARED_MCP_SCRIPT, item["kind"], item["name"]],
            })
    if entries != updated:
        settings["mcpServers"] = updated
        write_json(path, settings)


def prepare(provider):
    home = Path.home()
    runtime = Path(os.environ["XDG_RUNTIME_DIR"])
    with (runtime / "utaru-config.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ensure_vault_skill(provider)
        if provider == "antigravity":
            config = home / ".gemini" / "config"
            hooks_path = config / "hooks.json"
            hooks = json.loads(hooks_path.read_text()) if hooks_path.exists() else {}
            status_hooks = {
                event: [{"command": f"/usr/bin/python3 {SCRIPT} event {event}", "timeout": 3}]
                for event in ("SessionStart", "PreInvocation", "PostToolUse", "Stop")
            }
            if hooks.get("utaru-session-status") != status_hooks:
                hooks["utaru-session-status"] = status_hooks
                write_json(hooks_path, hooks)
            mcp_path = config / "mcp_config.json"
            mcp = json.loads(mcp_path.read_text()) if mcp_path.exists() else {}
            servers = mcp.setdefault("mcpServers", {})
            if "chrome-devtools" not in servers:
                servers["chrome-devtools"] = {
                    "command": "/usr/local/bin/utaru-chrome-mcp",
                    "args": [],
                }
                write_json(mcp_path, mcp)
        else:
            config = Path(os.environ["CODEX_HOME"]) / "config.toml"
            text = config.read_text() if config.exists() else ""
            settings = tomllib.loads(text)
            updated = text
            changed = False
            if "check_for_update_on_startup" not in settings:
                updated = "check_for_update_on_startup = false\n" + updated.lstrip("\n")
                changed = True
            if "mouse_scroll_speed" not in settings.get("tui", {}):
                if "[tui]" in updated:
                    updated = re.sub(r"(?m)^\[tui\]\s*$", "[tui]\nmouse_scroll_speed = 4", updated, count=1)
                else:
                    updated = updated.rstrip() + "\n\n[tui]\nmouse_scroll_speed = 4\n"
                changed = True
            if "chrome-devtools" not in settings.get("mcp_servers", {}):
                updated = updated.rstrip() + '\n\n[mcp_servers.chrome-devtools]\ncommand = "/usr/local/bin/utaru-chrome-mcp"\n'
                changed = True
            if changed:
                config.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(mode="w", dir=config.parent, delete=False) as pending:
                    pending.write(updated)
                os.replace(pending.name, config)


def plugin_context(event, payload, identifier, runtime):
    agy = event == "PreInvocation" or "hookEventName" in payload
    if not runtime or event != ("PreInvocation" if agy else "SessionStart"):
        return {}
    source = os.environ.get("UTARU_PLUGIN_RULES")
    marker = None
    if identifier and CONVERSATION.fullmatch(identifier):
        marker = Path.home() / ".local" / "state" / "utaru" / "plugin-rules" / identifier
    elif agy and source:
        marker = Path(runtime) / f"{Path(source).name}.plugin-session"
    if not source:
        if not marker or not marker.is_file():
            return {}
        marker.unlink(missing_ok=True)
        text = "Utaru plugin rules are now disabled. Disregard previous Utaru plugin rules."
    else:
        # Both CLIs retain injected context in the conversation across resumes.
        retained = agy or payload.get("source") == "resume"
        previous = {}
        if retained and marker and marker.is_file():
            try:
                with marker.open() as file:
                    value = json.loads(file.read(1024))
                if isinstance(value, dict):
                    previous = value
            except (OSError, ValueError):
                pass
        if previous.get("source") == source:
            return {}
        rules = Path(source).read_bytes()
        digest = hashlib.sha256(rules).hexdigest()
        if marker:
            write_json(marker, {"source": source, "digest": digest})
        if previous.get("digest") == digest:
            return {}
        text = "Active Utaru plugin rules. Replace any previous Utaru plugin rules.\n\n" + rules.decode("utf-8")
    if agy:
        return {"injectSteps": [{"systemMessage": {"systemMessage": text}}]}
    return {"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}}


def publish(event):
    session = os.environ.get("UTARU_SESSION_ID", "")
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if event in ("shell-idle", "shell-working"):
        payload = {}
    else:
        payload = json.load(sys.stdin)
    identifier = payload.get("conversationId") or payload.get("session_id")
    output = plugin_context(event, payload, identifier, runtime)
    if output or "hookEventName" in payload:
        print(json.dumps(output, ensure_ascii=False))
    if not runtime or not SESSION.fullmatch(session):
        return
    path = Path(runtime) / f"{session}.status"
    state = {
        "SessionStart": "ready", "UserPromptSubmit": "working", "PreInvocation": "working",
        "PermissionRequest": "waiting", "PreToolUse": "working", "PostToolUse": "working",
        "Stop": "working" if payload.get("fullyIdle") is False else "idle",
        "Interrupt": "idle", "shell-idle": "idle", "shell-working": "working",
    }[event]
    update = {"state": state, "at": time.time_ns() // 1_000_000,
              "chat": identifier if identifier and CONVERSATION.fullmatch(identifier) else None}
    if event == "Stop" and state == "idle":
        # Pass only the failure category, never provider diagnostics or assistant prose.
        error = payload.get("error")
        reason = " ".join(str(value) for value in (error, payload.get("errorCode"), payload.get("error_code")) if value)
        if re.search(r"usage[_ -]?limit[_ -]?exceeded|quota[_ -]?(?:exceeded|exhausted)|insufficient_quota|hit your usage limit", reason, re.I):
            update["quota"] = "1w" if "week" in reason.lower() else "5h" if re.search(r"5[- ]?h", reason, re.I) else "unknown"
        write_json(path.with_suffix(".completed"), update)
    write_json(path, update)


try:
    if sys.argv[1] == "prepare":
        prepare(sys.argv[2])
    elif sys.argv[1] == "skills":
        prepare_skills(sys.argv[2])
    elif sys.argv[1] == "mcp":
        runtime = Path(os.environ["XDG_RUNTIME_DIR"])
        with (runtime / "utaru-config.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            sync_shared_mcp(Path.home() / ".gemini" / "config")
    elif sys.argv[1] == "theme":
        print(json.dumps({"theme": account_theme(sys.argv[2], sys.argv[3:])}))
    elif sys.argv[1] == "orchestrator":
        print(json.dumps({"orchestrator": account_orchestrator(sys.argv[2:])}))
    else:
        publish(sys.argv[2])
except (KeyError, OSError, TypeError, ValueError):
    if sys.argv[1] == "skills":
        sys.exit("UTR-060: Could not configure shared skills.")
    if sys.argv[1] == "theme":
        sys.exit("UTR-079: Could not read or save the account theme.")
    if sys.argv[1] == "prepare":
        print("UTR-060: Could not configure account integrations.", file=sys.stderr)
    if sys.argv[1] == "mcp":
        print("UTR-096: Could not configure shared MCP for Antigravity.", file=sys.stderr)

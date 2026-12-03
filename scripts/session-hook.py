import fcntl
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


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as pending:
        json.dump(value, pending, ensure_ascii=False)
    try:
        os.replace(pending.name, path)
    finally:
        if os.path.exists(pending.name):
            os.unlink(pending.name)


def prepare(provider):
    home = Path.home()
    runtime = Path(os.environ["XDG_RUNTIME_DIR"])
    with (runtime / "utaru-config.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if provider == "antigravity":
            config = home / ".gemini" / "config"
            hooks_path = config / "hooks.json"
            hooks = json.loads(hooks_path.read_text()) if hooks_path.exists() else {}
            if "utaru-session-status" not in hooks:
                hooks["utaru-session-status"] = {
                    event: [{"command": f"/usr/bin/python3 {SCRIPT} event {event}", "timeout": 3}]
                    for event in ("SessionStart", "PreInvocation", "Stop")
                }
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
            if "chrome-devtools" not in settings.get("mcp_servers", {}):
                config.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(mode="w", dir=config.parent, delete=False) as pending:
                    pending.write(text.rstrip() + '\n\n[mcp_servers.chrome-devtools]\ncommand = "/usr/local/bin/utaru-chrome-mcp"\n')
                os.replace(pending.name, config)


def publish(event):
    session = os.environ.get("UTARU_SESSION_ID", "")
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if not runtime or not SESSION.fullmatch(session):
        return
    path = Path(runtime) / f"{session}.status"
    if event in ("shell-idle", "shell-working"):
        payload = {}
    else:
        payload = json.load(sys.stdin)
    identifier = payload.get("conversationId") or payload.get("session_id")
    state = {
        "SessionStart": "ready", "UserPromptSubmit": "working", "PreInvocation": "working",
        "PermissionRequest": "waiting", "PreToolUse": "working", "PostToolUse": "working",
        "Stop": "working" if payload.get("fullyIdle") is False else "idle",
        "Interrupt": "idle", "shell-idle": "idle", "shell-working": "working",
    }[event]
    write_json(path, {"state": state, "at": time.time_ns() // 1_000_000,
                      "chat": identifier if identifier and CONVERSATION.fullmatch(identifier) else None})


try:
    if sys.argv[1] == "prepare":
        prepare(sys.argv[2])
    else:
        publish(sys.argv[2])
except (KeyError, OSError, TypeError, ValueError):
    if sys.argv[1] == "prepare":
        print("UTR-060: Could not configure account integrations.", file=sys.stderr)

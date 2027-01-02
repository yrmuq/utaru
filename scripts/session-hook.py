import fcntl
import hashlib
import json
import os
import re
import socket
import subprocess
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
    if provider == "grok":
        return
    if provider == "antigravity":
        config = home / ".gemini" / "config"
        manifest = config / "skills.json"
        settings = json.loads(manifest.read_text()) if manifest.exists() else {}
        entries = [{"path": "/skills"}, {"path": str(BUILTIN_SKILLS_ROOT)}]
        if settings.get("entries") != entries:
            settings["entries"] = entries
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
        if provider == "grok":
            prepare_grok(home, {})
            return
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
    if provider == "grok":
        return None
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


def load_plugin_extensions():
    source = os.environ.get("UTARU_PLUGIN_EXTENSIONS")
    if not source:
        return {"hooks": {}, "mcp": {}}
    try:
        data = json.loads(Path(source).read_text())
        if isinstance(data, dict):
            return {
                "portable": data.get("portable") if isinstance(data.get("portable"), list) else [],
                "hooks": data.get("hooks") if isinstance(data.get("hooks"), dict) else {},
                "mcp": data.get("mcp") if isinstance(data.get("mcp"), dict) else {},
            }
    except (OSError, ValueError):
        pass
    return {"hooks": {}, "mcp": {}}


def sanitize_mcp_entry(cfg):
    clean = {}
    if isinstance(cfg.get("command"), str) and cfg["command"].strip():
        clean["command"] = cfg["command"].strip()
        if isinstance(cfg.get("args"), list):
            clean["args"] = [str(a) for a in cfg["args"] if isinstance(a, (str, int, float))]
        if isinstance(cfg.get("env"), dict):
            clean["env"] = {str(k): str(v) for k, v in cfg["env"].items() if isinstance(k, str) and isinstance(v, str)}
    elif isinstance(cfg.get("url"), str) and cfg["url"].strip():
        clean["url"] = cfg["url"].strip()
        if isinstance(cfg.get("headers"), dict):
            clean["headers"] = {str(k): str(v) for k, v in cfg["headers"].items() if isinstance(k, str) and isinstance(v, str)}
    return clean


def format_toml_value(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return "[" + ", ".join(json.dumps(str(v)) for v in value) + "]"
    return json.dumps(str(value))


def sync_codex_plugin_mcp(text, mcp_map, headers_key="http_headers"):
    start_marker = "# BEGIN UTARU PLUGIN MCP"
    end_marker = "# END UTARU PLUGIN MCP"
    pattern = re.compile(r"\n*" + re.escape(start_marker) + r"[\s\S]*?" + re.escape(end_marker) + r"\n*", re.M)
    cleaned = pattern.sub("\n", text).rstrip()
    blocks = []
    for key, raw in sorted(mcp_map.items()):
        cfg = sanitize_mcp_entry(raw)
        if not cfg:
            continue
        lines = [f'[mcp_servers.{json.dumps(key)}]']
        if "command" in cfg:
            lines.append(f'command = {format_toml_value(cfg["command"])}')
            if cfg.get("args"):
                lines.append(f'args = {format_toml_value(cfg["args"])}')
        elif "url" in cfg:
            lines.append(f'url = {format_toml_value(cfg["url"])}')
        if cfg.get("env"):
            lines.append(f'[mcp_servers.{json.dumps(key)}.env]')
            for ek, ev in cfg["env"].items():
                lines.append(f'{json.dumps(ek)} = {format_toml_value(ev)}')
        if cfg.get("headers"):
            lines.append(f'[mcp_servers.{json.dumps(key)}.{headers_key}]')
            for hk, hv in cfg["headers"].items():
                lines.append(f'{json.dumps(hk)} = {format_toml_value(hv)}')
        blocks.append("\n".join(lines))
    if not blocks:
        return cleaned + ("\n" if cleaned else "")
    section = f"\n\n{start_marker}\n" + "\n\n".join(blocks) + f"\n{end_marker}\n"
    return cleaned + section


def prepare_grok(home, plugin_ext):
    path = home / ".grok" / "config.toml"
    path.parent.mkdir(parents=True, exist_ok=True)
    text = path.read_text() if path.exists() else ""
    settings = tomllib.loads(text)
    original = text
    isolated = os.environ.get("GROK_HOME")
    if isolated:
        # Only the generated configuration is per launch. Keep the native history and shared skills.
        (path.parent / "agent-host").mkdir(mode=0o700, exist_ok=True)
        for folder in ("agent-host", "skills"):
            (Path(isolated) / folder).symlink_to(path.parent / folder, target_is_directory=True)
        path = Path(isolated) / "config.toml"
    if "skills" not in settings:
        text += '\n[skills]\npaths = ["/skills", "/opt/utaru/scripts/agent-skills"]\n'
    if "cli" not in settings:
        text += '\n[cli]\nauto_update = false\nuse_leader = false\n'
    servers = {"chrome-devtools": {"command": "/usr/local/bin/utaru-chrome-mcp"}}
    catalog = Path(os.environ.get("UTARU_SHARED_AUTH_DIR") or "/run/utaru/shared-auth") / "mcp.json"
    if catalog.exists():
        for item in json.loads(catalog.read_text()):
            servers["utaru-" + item["name"]] = {
                "command": "/usr/local/bin/node",
                "args": [SHARED_MCP_SCRIPT, item["kind"], item["name"]],
            }
    if isolated or os.environ.get("UTARU_BOT_SESSION") == "1":
        servers.update(plugin_ext.get("mcp", {}))
    updated = sync_codex_plugin_mcp(text, servers, "headers")
    if isolated and os.environ.get("UTARU_GROK_CONVERSATION"):
        for event in ("SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "StopFailure", "SessionEnd"):
            command = f"/usr/bin/python3 {SCRIPT} grok-event {event}"
            updated += f'\n[[hooks.{event}]]\nhooks = [{{type = "command", command = "{command}", timeout = 3}}]\n'
    tomllib.loads(updated)
    if isolated or updated != original:
        with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as pending:
            pending.write(updated)
        os.replace(pending.name, path)


def prepare(provider):
    home = Path.home()
    runtime = Path(os.environ["XDG_RUNTIME_DIR"])
    plugin_ext = load_plugin_extensions()
    with (runtime / "utaru-config.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        ensure_vault_skill(provider)
        if provider == "grok":
            prepare_grok(home, plugin_ext)
        elif provider == "antigravity":
            config = home / ".gemini" / "config"
            hooks_path = config / "hooks.json"
            hooks = json.loads(hooks_path.read_text()) if hooks_path.exists() else {}
            status_hooks = {
                event: [{"command": f"/usr/bin/python3 {SCRIPT} event {event}", "timeout": 3}]
                for event in ("SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop")
            }
            next_hooks = {k: v for k, v in hooks.items() if not k.startswith("utaru-plugin:")}
            next_hooks["utaru-session-status"] = status_hooks
            for plugin_id, p_hooks in plugin_ext["hooks"].items():
                if isinstance(p_hooks, dict) and p_hooks:
                    next_hooks[f"utaru-plugin:{plugin_id}"] = p_hooks
            if hooks != next_hooks:
                write_json(hooks_path, next_hooks)
            mcp_path = config / "mcp_config.json"
            mcp = json.loads(mcp_path.read_text()) if mcp_path.exists() else {}
            servers = mcp.get("mcpServers", {})
            next_servers = {k: v for k, v in servers.items() if not k.startswith("utaru-plugin-")}
            if "chrome-devtools" not in next_servers:
                next_servers["chrome-devtools"] = {
                    "command": "/usr/local/bin/utaru-chrome-mcp",
                    "args": [],
                }
            for key, raw in plugin_ext["mcp"].items():
                clean = sanitize_mcp_entry(raw)
                if clean:
                    next_servers[key] = clean
            if servers != next_servers:
                mcp["mcpServers"] = next_servers
                write_json(mcp_path, mcp)
        else:
            codex_home = Path(os.environ["CODEX_HOME"])
            config = codex_home / "config.toml"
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
            synced = sync_codex_plugin_mcp(updated, plugin_ext["mcp"])
            if synced != updated:
                updated = synced
                changed = True
            if changed:
                config.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(mode="w", dir=config.parent, delete=False) as pending:
                    pending.write(updated)
                os.replace(pending.name, config)
            codex_hooks_path = codex_home / "hooks.json"
            if codex_hooks_path.exists() or plugin_ext["hooks"]:
                existing_hooks = json.loads(codex_hooks_path.read_text()) if codex_hooks_path.exists() else {}
                next_codex_hooks = {k: v for k, v in existing_hooks.items() if not k.startswith("utaru-plugin:")}
                for plugin_id, p_hooks in plugin_ext["hooks"].items():
                    if isinstance(p_hooks, dict) and p_hooks:
                        next_codex_hooks[f"utaru-plugin:{plugin_id}"] = p_hooks
                if existing_hooks != next_codex_hooks:
                    write_json(codex_hooks_path, next_codex_hooks)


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


def portable_input(event, payload, identifier):
    if event == "PreInvocation":
        if payload.get("invocationNum", 0) != 0:
            return
        event = "UserPromptSubmit"
    if event not in ("SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"):
        return
    data = {"hook_event_name": event, "session_id": identifier, "cwd": payload.get("cwd") or os.getcwd()}
    if event == "UserPromptSubmit":
        data["prompt"] = payload.get("prompt", payload.get("lastUserInput", ""))
    elif event in ("PreToolUse", "PostToolUse"):
        tool = payload.get("toolCall") or {}
        data.update(tool_use_id=payload.get("tool_use_id") or tool.get("id"),
                    tool_name=payload.get("tool_name") or tool.get("name"),
                    tool_input=payload.get("tool_input", tool.get("args", {})))
        if event == "PostToolUse":
            data["tool_result"] = payload.get("tool_response", payload.get("result"))
    elif event == "Stop":
        data["continuation_active"] = bool(payload.get("stop_hook_active", payload.get("continuationActive")))
    return data


def portable_output(event, payload, identifier, output):
    if not identifier or not os.environ.get("UTARU_PLUGIN_EXTENSIONS"):
        return output
    data = portable_input(event, payload, identifier)
    if not data:
        return output
    agy = event == "PreInvocation" or "hookEventName" in payload
    name = data["hook_event_name"]
    deadline = time.monotonic() + 2.2
    for plugin in load_plugin_extensions().get("portable", []):
        root = Path(plugin["root"])
        if not root.is_absolute() or root.is_symlink() or not root.is_dir():
            continue
        for handler in plugin["hooks"].get(name, []):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return output
            # This process runs as the sandboxed account. Never evaluate command strings in a shell.
            try:
                with tempfile.TemporaryFile() as result:
                    subprocess.run([handler["command"], *handler.get("args", [])],
                                   cwd=root, env={**os.environ, "PLUGIN_ROOT": str(root)},
                                   input=json.dumps(data).encode(), stdout=result, stderr=subprocess.DEVNULL,
                                   timeout=remaining, check=True)
                    if result.tell() > 65536:
                        continue
                    result.seek(0)
                    response = json.load(result)
            except (OSError, ValueError, subprocess.SubprocessError):
                continue
            if not isinstance(response, dict):
                continue
            reason = response.get("reason")
            decision = response.get("decision")
            context = response.get("additional_context")
            if decision == "deny" and isinstance(reason, str) and reason:
                if name == "PreToolUse":
                    if agy:
                        return {"decision": "deny", "reason": reason}
                    return {"hookSpecificOutput": {"hookEventName": event, "permissionDecision": "deny",
                                                   "permissionDecisionReason": reason}}
                if name == "UserPromptSubmit":
                    if agy:
                        return {"terminationBehavior": "terminate", "injectSteps": [{"errorMessage": {"userMessage": reason}}]}
                    return {"decision": "block", "reason": reason}
            if name == "Stop" and decision == "continue" and isinstance(reason, str) and reason:
                if not data["continuation_active"] and payload.get("terminationReason") not in ("USER_CANCELED", "ERROR"):
                    return {"decision": "continue" if agy else "block", "reason": reason}
            # "allow" only means the plugin has no objection. Provider approvals still apply.
            if name not in ("SessionStart", "UserPromptSubmit", "PostToolUse") or not isinstance(context, str) or not context:
                continue
            if not agy:
                detail = output.setdefault("hookSpecificOutput", {"hookEventName": event})
                detail["additionalContext"] = (detail.get("additionalContext", "") + "\n" + context).strip()
            elif name == "PostToolUse":
                output["overwriteResult"] = output.get("overwriteResult", payload.get("result", "")) + "\n" + context
            else:
                output.setdefault("injectSteps", []).append({"systemMessage": {"systemMessage": context}})
    return output


def report_child(event, payload, identifier):
    parent = payload.get("rootConversationId")
    if not parent or parent == identifier or not identifier:
        return False
    target = os.environ.get("UTARU_SHARED_AUTH_SOCK")
    if target and os.environ.get("UTARU_SHARED_AUTH_CHAT") and event in ("SessionStart", "PreInvocation", "Stop"):
        status = "working"
        if event == "Stop" and payload.get("fullyIdle") is not False:
            status = {"ERROR": "failed", "USER_CANCELED": "stopped"}.get(payload.get("terminationReason"), "completed")
        data = {"parent": parent, "id": identifier, "status": status}
        try:
            with socket.socket(socket.AF_UNIX) as channel:
                channel.settimeout(0.25)
                channel.connect(target)
                channel.sendall(("agent-status " + json.dumps(data) + "\n").encode())
        except OSError:
            pass
    return True


def handle_drafts(event, payload, chat, output, runtime):
    from account_storage import tracked_drafts
    marker = runtime / f"{chat}.drafts"
    try:
        if event == "PreInvocation":
            if payload.get("invocationNum", 0) == 0:
                write_json(marker, tracked_drafts(Path.home(), chat))
        elif payload.get("fullyIdle") is not False and output.get("decision") not in ("continue", "block"):
            previous = json.loads(marker.read_text())
            marker.unlink()
            if (isinstance(previous, list) and not payload.get("error")
                    and payload.get("terminationReason") not in ("USER_CANCELED", "ERROR")):
                tracked_drafts(Path.home(), chat, set(previous))
    except (OSError, ValueError, TypeError):
        pass  # Missing draft state must not affect status reporting.


def publish(event, grok=False):
    session = os.environ.get("UTARU_SESSION_ID", "")
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if event in ("shell-idle", "shell-working"):
        payload = {}
    else:
        payload = json.load(sys.stdin)
    if grok:
        identifier = os.environ.get("UTARU_GROK_CONVERSATION", "")
        current = payload.get("session_id") or payload.get("sessionId") or os.environ.get("GROK_SESSION_ID")
        if (not CONVERSATION.fullmatch(identifier) or (current and current != identifier)
                or payload.get("parent_session_id") or payload.get("is_subagent")):
            return
        output = {}
    else:
        identifier = payload.get("conversationId") or payload.get("session_id")
        output = plugin_context(event, payload, identifier, runtime)
        output = portable_output(event, payload, identifier, output)
        if output or "hookEventName" in payload:
            print(json.dumps(output, ensure_ascii=False))
    if (event in ("PreInvocation", "Stop") and runtime and payload.get("conversationId")
            and CONVERSATION.fullmatch(identifier) and re.fullmatch(r"/core/agy-[1-9]\d*", str(Path.home()))):
        handle_drafts(event, payload, identifier, output, Path(runtime))
    if report_child(event, payload, identifier):
        return
    if not runtime or not SESSION.fullmatch(session):
        return
    path = Path(runtime) / f"{session}.status"
    state = {
        "SessionStart": "ready", "UserPromptSubmit": "working", "PreInvocation": "working",
        "PermissionRequest": "waiting", "PreToolUse": "working", "PostToolUse": "working",
        "Stop": "working" if payload.get("fullyIdle") is False else "idle",
        "StopFailure": "idle", "SessionEnd": "idle", "Interrupt": "idle", "shell-idle": "idle", "shell-working": "working",
    }[event]
    update = {"state": state, "at": time.time_ns() // 1_000_000,
              "chat": identifier if identifier and CONVERSATION.fullmatch(identifier) else None}
    if event in ("Stop", "StopFailure") and state == "idle":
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
        publish(sys.argv[2], grok=sys.argv[1] == "grok-event")
except (KeyError, OSError, TypeError, ValueError):
    if sys.argv[1] == "skills":
        sys.exit("UTR-060: Could not configure shared skills.")
    if sys.argv[1] == "theme":
        sys.exit("UTR-079: Could not read or save the account theme.")
    if sys.argv[1] == "prepare":
        print("UTR-060: Could not configure account integrations.", file=sys.stderr)
        if sys.argv[2] == "grok":
            sys.exit(1)
    if sys.argv[1] == "mcp":
        print("UTR-096: Could not configure shared MCP for Antigravity.", file=sys.stderr)

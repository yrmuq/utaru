"""Private control socket for the optional Utaru network service."""
import hashlib
import ipaddress
import json
import os
import re
import socket
import socketserver
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import engine
from profiles import Fault, check, describe_profile, exceptions, parse_profile, subscription

CONTROL = Path("/run/utaru-proxy/control.sock")
DEFAULT = dict(block=True, local=True, dns=True, automatic=True, fallback=True, restore=False,
               strategy="order", interval=60, exclude=[])
EVENTS = ("lost", "restored", "switched", "subscription", "update")


def now():
    return int(time.time())


def settings_for(base, updates):
    check(isinstance(updates, dict), 632)
    cfg = {**base, **{k: v for k, v in updates.items() if k in DEFAULT}}
    check(all(type(cfg[k]) is bool for k in ("block", "local", "dns", "automatic", "fallback", "restore")), 632)
    check(cfg["strategy"] in ("order", "latency") and type(cfg["interval"]) is int and
          15 <= cfg["interval"] <= 3600, 632)
    exceptions(cfg["exclude"])
    return cfg


def fetch_subscription(url):
    check(isinstance(url, str) and url.isprintable() and "\\" not in url and " " not in url, 637)
    address = urlsplit(url)
    check(address.scheme == "https" and address.hostname and address.username is None and not address.fragment, 637)
    check(re.fullmatch(r"[a-zA-Z0-9.-]+", address.hostname) and url.isascii() and len(url) <= 8192, 637)
    port = address.port or 443
    results = socket.getaddrinfo(address.hostname, port, type=socket.SOCK_STREAM)
    ips = [ipaddress.ip_address(row[4][0]) for row in results]
    check(ips and all(ip.is_global and not ip.is_multicast for ip in ips), 637)
    ip = str(ips[0]) if ips[0].version == 4 else f"[{ips[0]}]"
    data = engine.curl(url, resolve=f"{address.hostname}:{port}:{ip}", limit=2097152, timeout=20)
    return subscription(data.decode("utf-8-sig"))


class Manager:
    def __init__(self, path, driver):
        self.path, self.engine = path, driver
        self.lock = threading.Lock()
        self.state = dict(profiles=[], subscriptions=[], settings=DEFAULT.copy(), version=None, previous=None,
                          latest=None, desired=None, logs=[], events=[], versionCheck=0)
        try:
            saved = json.loads(path.read_text())
        except FileNotFoundError:
            pass
        else:
            check(isinstance(saved, dict) and "desired" in saved, 640)
            self.state.update(saved)
            self.state["settings"] = settings_for(DEFAULT, self.state["settings"])
        self.active = None
        self.metrics = {}
        self.phase = "off"
        self.problem = None
        self.problem_kind = None
        self.dirty = False
        self.due = 0
        self.last = None
        self.stop_requested = False
        self.publish()

    @property
    def settings(self):
        return self.state["settings"]

    def persist(self):
        temp = self.path.with_suffix(".tmp")
        try:
            with temp.open("w") as out:
                os.fchmod(out.fileno(), 0o600)
                json.dump(self.state, out)
                out.flush()
                os.fsync(out.fileno())
            temp.replace(self.path)
        except OSError:
            self.dirty = True
            raise Fault(640) from None
        self.dirty = False

    def publish(self):
        s = self.state
        # The public snapshot never contains configurations, passwords or subscription URLs.
        snapshot = {k: s[k] for k in ("desired", "settings", "version", "previous", "latest")}
        if self.problem_kind:
            snapshot["problemKind"] = self.problem_kind
        snapshot.update(phase=self.phase, active=self.active, problem=self.problem,
            profiles=[dict(id=p["id"], name=p["name"], protocol=p["outbound"]["protocol"], sub=p.get("sub"),
                           **self.metrics.get(p["id"], {})) for p in s["profiles"]],
            subscriptions=[{k: v for k, v in row.items() if k != "url"} for row in s["subscriptions"]],
            logs=s["logs"][:], events=s["events"][:])
        self.public = snapshot

    def record(self, kind, name="", code=None):
        row = dict(id=uuid.uuid4().hex, at=now(), kind=kind, name=name, code=code)
        for key, count in (("logs", 100), ("events", 50)):
            if key == "events" and kind not in EVENTS:
                continue
            self.state[key] = [row, *self.state[key][:count-1]]

    def profile(self, key):
        p = next((p for p in self.state["profiles"] if p["id"] == key), None)
        check(p, 631)
        return p

    def check_one(self, p):
        try:
            self.metrics[p["id"]] = self.engine.test(self.state["version"], p, self.settings)
            return True
        except Exception as error:
            self.failed(p, error)
            return False

    def failed(self, p, error):
        metric = {"failed": True, "checked": now()}
        if isinstance(error, engine.ProbeFailure):
            metric["problemKind"] = error.kind
        self.metrics[p["id"]] = metric

    def candidates(self, omit=None):
        profiles = self.state["profiles"]
        primary = self.profile(self.state["desired"])
        start = profiles.index(self.profile(omit)) if omit else profiles.index(primary)
        if not omit:
            yield primary
        if not self.settings["fallback"]:
            if omit:
                yield primary
            return
        others = [p for p in profiles[start+1:] + profiles[:start] if p["id"] != omit]
        if self.settings["strategy"] == "latency":
            online = []
            for p in others:
                if self.stop_requested:
                    return
                if self.check_one(p):
                    online.append(p)
            others = sorted(online, key=lambda p: self.metrics[p["id"]]["latency"])
        yield from others
        if omit:
            # Do not leave a single usable profile offline for a full interval after a transient fault.
            yield profiles[start]

    def activate(self, p):
        self.engine.spawn(self.state["version"], p, self.settings, validate=True)
        result = self.engine.connect(self.state["version"], p, self.settings)
        self.metrics[p["id"]] = result
        self.active = p["id"]
        self.phase, self.problem, self.problem_kind = "online", None, None
        if self.last and self.last != self.active:
            self.record("switched", p["name"])
        elif self.last:
            self.record("restored", p["name"])
        else:
            self.record("connected", p["name"])
        self.last = self.active

    def recover(self, omit=None):
        self.phase = "connecting"
        self.problem = self.problem_kind = None
        self.active = None
        self.publish()
        self.engine.offline(self.settings)
        for p in self.candidates(omit):
            if self.stop_requested:
                return
            try:
                self.activate(p)
                return
            except Exception as e:
                self.failed(p, e)
                self.problem = e.code if isinstance(e, Fault) else "UTR-636"
                self.problem_kind = self.metrics[p["id"]].get("problemKind")
                self.record("failed", p["name"], self.problem)
                if self.problem in ("UTR-632", "UTR-634", "UTR-640"):
                    break
        self.phase = "failed"
        self.problem = self.problem or "UTR-636"

    def monitor(self):
        primary = self.state["desired"]
        if self.active:
            current = self.profile(self.active)
            try:
                check(self.engine.child is not None and self.engine.child.poll() is None, 636)
                self.metrics[self.active] = self.engine.probe()
            except Exception as error:
                self.failed(current, error)
                self.record("lost", current["name"])
                self.recover(self.active)
                return
            if primary != self.active and self.settings["restore"] and self.check_one(self.profile(primary)):
                self.recover()
        elif primary:
            self.recover()

    def refresh(self, item, new=False):
        item["next"] = now() + item["hours"] * 3600
        try:
            rows = fetch_subscription(item["url"])
            by_id = {}
            for row in rows:
                key = hashlib.sha256((item["id"] + json.dumps(row["outbound"], sort_keys=True)).encode()).hexdigest()[:32]
                by_id[key] = dict(row, id=key, sub=item["id"])
            existing = self.state["profiles"]
            kept = [p for p in existing if p.get("sub") != item["id"]]
            check(by_id and len(kept) + len(by_id) <= 512, 637)
            # Validate the complete replacement before changing the working list.
            for row in by_id.values():
                self.engine.spawn(self.state["version"], row, self.settings, validate=True)
            keys = {p["id"] for p in existing if p.get("sub") == item["id"]}
            missing = keys - by_id.keys()
            replacement = next(iter(by_id))
            updated = [by_id.pop(p["id"], p) for p in existing if p["id"] not in missing]
            self.state["profiles"] = updated + list(by_id.values())
        except Exception:
            item["failed"] = True
            self.record("subscription", item["name"], "UTR-637")
            raise Fault(637) from None
        if new:
            self.state["subscriptions"].append(item)
        item.update(checked=now(), failed=False)
        self.record("refreshed", item["name"])
        if self.state["desired"] in missing:
            self.state["desired"] = replacement
        if self.active in missing:
            self.recover()

    def version(self):
        self.state["versionCheck"] = now() + 86400
        try:
            current = engine.release()[0]
        except Exception:
            raise Fault(633) from None
        if current != self.state["latest"] and current != self.state["version"]:
            self.record("update", current)
        self.state["latest"] = current

    def action(self, body):
        action, key, s = body.get("action"), body.get("id"), self.state
        if action in ("install", "rollback"):
            check(not s["desired"], 638)
            if action == "install":
                try:
                    version = engine.install()
                except Exception:
                    raise Fault(633) from None
                s["latest"] = version
                s["versionCheck"] = now() + 86400
            else:
                version = s["previous"]
                self.engine.binary(version)
            if version != s["version"]:
                s["previous"], s["version"] = s["version"], version
            self.record(action, version)
        elif action == "checkVersion":
            self.version()
        elif action == "settings":
            cfg = settings_for(self.settings, body["settings"])
            check(any(engine.probe_urls(cfg)), 632)
            before = self.settings
            s["settings"] = cfg
            if s["desired"] and any(before[k] != cfg[k] for k in ("block", "exclude", "local", "dns")):
                self.recover()
            self.due = now() + cfg["interval"]
        elif action == "save":
            old = self.profile(key) if key else None
            if old:
                check(not old.get("sub"), 638)
            p = parse_profile(body["profile"], old)
            self.engine.spawn(s["version"], p, self.settings, validate=True)
            if key:
                old.update(p)
                self.metrics.pop(key, None)
                if key in (self.active, s["desired"]):
                    self.recover()
                    self.due = now() + self.settings["interval"]
            else:
                check(len(s["profiles"]) < 512)
                key = uuid.uuid4().hex
                s["profiles"].append(dict(p, id=key))
            return {"savedId": key}
        elif action == "order":
            order = body["order"]
            check(len(order) == len(s["profiles"]) and set(order) == {p["id"] for p in s["profiles"]})
            s["profiles"] = [self.profile(i) for i in order]
        elif action == "remove":
            p = self.profile(key)
            check(key not in (self.active, s["desired"]) and not p.get("sub"), 638)
            s["profiles"].remove(p)
        elif action == "subscribe":
            name, hours = body["name"].strip(), body["hours"]
            check(name and len(name) <= 120 and type(hours) is int and 1 <= hours <= 720 and
                  len(s["subscriptions"]) < 32, 637)
            self.refresh(dict(name=name, id=uuid.uuid4().hex, url=body["url"], hours=hours), True)
        elif action in ("refresh", "unsubscribe"):
            item = next((r for r in s["subscriptions"] if r["id"] == key), None)
            check(item, 637)
            if action == "refresh":
                self.refresh(item)
            else:
                removed = [p for p in s["profiles"] if p.get("sub") == key]
                check(all(p["id"] not in (self.active, s["desired"]) for p in removed), 638)
                s["profiles"] = [p for p in s["profiles"] if p not in removed]
                s["subscriptions"].remove(item)
        elif action == "test":
            check(self.check_one(self.profile(key)), 636)
        elif action == "connect":
            p = self.profile(key)
            self.engine.spawn(s["version"], p, self.settings, validate=True)
            if self.active and self.active != key:
                check(self.check_one(p), 636)
            previous = s["desired"]
            s["desired"] = key
            try:
                self.persist()
            except Fault:
                s["desired"] = previous
                raise
            self.recover()
            self.due = now() + self.settings["interval"]
        elif action == "disconnect":
            self.engine.offline(self.settings, direct=True)
            self.phase, self.active, self.problem, self.last = "off", None, None, None
            self.problem_kind = None
            s["desired"] = None
            self.record("disconnected")
        elif action == "tick":
            if s["desired"] and (self.due <= now() or (
                    self.engine.child and self.engine.child.poll() is not None)):
                self.monitor()
                self.due = now() + self.settings["interval"]
            elif s["version"] and s["versionCheck"] <= now():
                self.version()
            else:
                for item in s["subscriptions"]:
                    if item["next"] <= now():
                        self.refresh(item)
                        break
                else:
                    return False
        else:
            raise Fault(631)
        return True

    def execute(self, body):
        action = body.get("action")
        if action == "status":
            return {**self.public, "busy": self.lock.locked()}
        if action == "inspect":
            return describe_profile(self.profile(body.get("id")))
        if not self.lock.acquire(False):
            if action == "disconnect":
                self.stop_requested = True
                return dict(busy=True)
            raise Fault(639)
        try:
            result = self.action(body)
            if result or self.dirty:
                self.persist()
        except Exception as exc:
            code = exc if isinstance(exc, Fault) else Fault(640)
            if self.phase == "connecting":
                self.phase, self.problem = "failed", code.code
                self.due = now() + self.settings["interval"]
            if not self.dirty or action != "tick":
                self.record("failed", code=code.code)
            if not self.dirty:
                self.persist()
            raise code from None
        finally:
            try:
                if self.stop_requested:
                    self.stop_requested = False
                    self.action({"action": "disconnect"})
                    self.persist()
                self.publish()
            finally:
                self.lock.release()
        return {**self.public, **result} if isinstance(result, dict) else self.public

    def boot(self):
        if not self.settings["automatic"]:
            self.state["desired"] = None
        if self.state["desired"]:
            self.engine.offline(self.settings)
            self.phase = "connecting"
        else:
            self.engine.offline(self.settings, direct=True)
        self.publish()

    def work(self):
        while True:
            try:
                self.execute({"action": "tick"})
            except Fault:
                pass
            time.sleep(2)


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(8)
        try:
            body = json.loads(self.rfile.readline(524289))
            check(isinstance(body, dict) and body.get("action") != "tick")
            if body.get("action") == "health":
                result = {"ready": self.server.worker.is_alive()}
            else:
                result = self.server.manager.execute(body)
        except Exception as e:
            result = {"error": e.code if isinstance(e, Fault) else "UTR-640"}
        try:
            self.wfile.write(json.dumps(result).encode() + b"\n")
        except OSError:
            pass


def prepare_server():
    engine.ROOT.mkdir(exist_ok=True)
    engine.ROOT.chmod(0o711)
    CONTROL.parent.mkdir(exist_ok=True)
    CONTROL.parent.chmod(0o700)
    CONTROL.unlink(missing_ok=True)
    driver = engine.Engine()
    try:
        manager = Manager(engine.ROOT / "state.json", driver)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError, Fault):
        # A damaged or unreadable file must never be treated as an explicit disconnect.
        driver.offline(DEFAULT)
        raise
    manager.boot()
    server = socketserver.ThreadingUnixStreamServer(str(CONTROL), Handler)
    server.manager = manager
    server.worker = threading.Thread(target=manager.work, daemon=True)
    return server


def start_server():
    delay = 2
    while True:
        try:
            return prepare_server()
        except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError, Fault, subprocess.SubprocessError) as error:
            code = error.code if isinstance(error, Fault) else "UTR-640"
            print(f"{code}: proxy startup failed ({type(error).__name__}). Retrying in {delay}s.", file=sys.stderr)
            time.sleep(delay)
            delay = min(60, delay * 2)


def healthy():
    try:
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(3)
            client.connect(str(CONTROL))
            client.sendall(b'{"action":"health"}\n')
            with client.makefile("rb") as stream:
                return json.loads(stream.readline(128)) == {"ready": True}
    except (OSError, ValueError):
        return False


if __name__ == "__main__":
    if "health" in sys.argv:
        sys.exit(0 if healthy() else 1)
    os.umask(0o077)
    with start_server() as server:
        server.worker.start()
        server.serve_forever()

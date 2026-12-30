from base64 import b64encode
from contextlib import redirect_stderr
from io import StringIO
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

from engine import BACKUP_PROBE, PROBE, PROBE_UID, Engine, ProbeFailure, config, firewall, probe_urls
from profiles import Fault, describe_profile, exceptions, normalize_outbound, parse_profile, subscription
from service import DEFAULT, Manager, healthy, start_server


class Process:
    def poll(self):
        return None


class Fake:
    child = None
    status = {}
    fails = False

    def spawn(self, version, p, settings, validate):
        assert validate

    def offline(self, settings, direct=False):
        self.child = None
        self.blocked = settings["block"] and not direct

    def test(self, version, p, settings):
        latency = self.status.get(p["name"])
        if latency is None:
            raise OSError()
        return dict(ip="192.0.2.1", latency=latency, country="GB", checked=123)

    def connect(self, version, p, settings):
        result = self.test(version, p, settings)
        self.child = Process()
        self.blocked = False
        return result

    def probe(self):
        if self.fails:
            raise OSError()
        return dict(ip="192.0.2.2", latency=15)


class ProxyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.driver = Fake()
        self.manager = Manager(Path(temp.name) / "state.json", self.driver)
        self.manager.state["version"] = "v26.11.9"
        self.ids = []
        for i in "ABC":
            view = self.api("save", profile={"name": i, "link": "socks5://u:private@host.test:1080"})
            self.ids.append(view["profiles"][-1]["id"])

    def api(self, action, **args):
        return self.manager.execute(dict(action=action, **args))

    def test_links(self):
        key = "12345678-1234-1234-1234-123456789abc"
        rows = [f"vless://{key}@server.test:443?security=reality&flow=xtls-rprx-vision&pbk=key&sid=abc#DE",
                f"vless://{key}@server.test:443?security=tls&type=xhttp&path=%2Fstream&mode=auto",
                "trojan://demo@server.test:443", "ss://YWVzLTI1Ni1nY206cGFzcw@server.test:8080",
                "vmess://" + b64encode(json.dumps(dict(id=key, add="server.test", port=123)).encode()).decode()]
        entries = subscription(b64encode("\n".join(rows).encode()).decode())
        self.assertEqual(len(entries), 5)
        self.assertEqual(entries[0]["outbound"]["settings"]["flow"], "xtls-rprx-vision")
        self.assertNotIn("vnext", entries[0]["outbound"]["settings"])
        self.assertEqual(entries[0]["outbound"]["streamSettings"]["realitySettings"]["publicKey"], "key")
        self.assertEqual(entries[1]["outbound"]["streamSettings"]["xhttpSettings"]["path"], "/stream")
        self.assertEqual(entries[2]["outbound"]["settings"]["password"], "demo")
        self.assertNotIn("servers", entries[2]["outbound"]["settings"])
        self.assertEqual(entries[3]["outbound"]["settings"]["password"], "pass")
        self.assertEqual(entries[3]["outbound"]["settings"]["method"], "aes-256-gcm")
        self.assertNotIn("servers", entries[3]["outbound"]["settings"])
        self.assertEqual(entries[4]["outbound"]["settings"]["id"], key)
        self.assertEqual(entries[4]["outbound"]["settings"]["security"], "auto")
        self.assertNotIn("vnext", entries[4]["outbound"]["settings"])
        self.assertNotIn("alterId", entries[4]["outbound"]["settings"])
        with self.assertRaises(Fault):
            parse_profile({"json": '{"protocol":"freedom"}'})
        with self.assertRaises(Fault):
            parse_profile({"link": "vless://invalid"})
        self.assertEqual(parse_profile({"json": '{"protocol":"wireguard","settings":{}}'})["outbound"]["tag"], "upstream")

    def test_legacy_nested_outbounds_normalize_to_flat(self):
        key = "12345678-1234-1234-1234-123456789abc"
        legacy_profiles = [
            {
                "name": "legacy-vless",
                "outbound": {
                    "protocol": "vless",
                    "tag": "upstream",
                    "settings": {"vnext": [{"address": "v.test", "port": 443, "users": [
                        {"id": key, "flow": "xtls-rprx-vision", "encryption": "none"}
                    ]}]},
                    "streamSettings": {"network": "raw", "security": "tls"},
                },
            },
            {
                "name": "legacy-vmess",
                "outbound": {
                    "protocol": "vmess",
                    "tag": "upstream",
                    "settings": {"vnext": [{"address": "m.test", "port": 443, "users": [
                        {"id": key, "security": "auto", "alterId": 0}
                    ]}]},
                },
            },
            {
                "name": "legacy-trojan",
                "outbound": {
                    "protocol": "trojan",
                    "tag": "upstream",
                    "settings": {"servers": [{"address": "t.test", "port": 443, "password": "pw"}]},
                },
            },
            {
                "name": "legacy-ss",
                "outbound": {
                    "protocol": "shadowsocks",
                    "tag": "upstream",
                    "settings": {"servers": [{"address": "s.test", "port": 8388, "method": "aes-256-gcm", "password": "pw"}]},
                },
            },
            {
                "name": "legacy-socks",
                "outbound": {
                    "protocol": "socks",
                    "tag": "upstream",
                    "settings": {"servers": [{"address": "k.test", "port": 1080, "users": [{"user": "u", "pass": "pw"}]}]},
                },
            },
            {
                "name": "legacy-http",
                "outbound": {
                    "protocol": "http",
                    "tag": "upstream",
                    "settings": {"servers": [{"address": "h.test", "port": 8080, "users": [{"user": "u", "pass": "pw"}]}]},
                },
            },
        ]
        for prof in legacy_profiles:
            built = config(prof, DEFAULT)["outbounds"][0]["settings"]
            self.assertNotIn("vnext", built)
            self.assertNotIn("servers", built)
            self.assertIn("address", built)
            self.assertIn("port", built)
            # Legacy profiles remain untouched on disk and still inspect without leaking secrets.
            inspected = parse_profile({"json": json.dumps(prof["outbound"])})["outbound"]["settings"]
            self.assertNotIn("vnext", inspected)
            self.assertNotIn("servers", inspected)
            desc = describe_profile(prof)
            self.assertEqual(desc["mode"], "manual")
            self.assertTrue(desc["hasSecret"])
            self.assertNotIn(key, json.dumps(desc))
            self.assertNotIn('"pw"', json.dumps(desc))
        self.assertNotIn("alterId", normalize_outbound(legacy_profiles[1]["outbound"])["settings"])
        self.assertIn("vnext", legacy_profiles[0]["outbound"]["settings"])

    def test_routes(self):
        with self.assertRaises(Fault):
            exceptions(["a\naccept"])
        with self.assertRaises(Fault):
            exceptions(["fe80::1%net"])
        strict = firewall("blocked", DEFAULT)
        self.assertIn("ct direction reply return", strict)
        self.assertIn("dport 53 drop", strict)
        self.assertIn('oifname != "utaru0" counter drop', strict)
        self.assertIn("hook postrouting", strict)
        self.assertNotIn("mark set", firewall("direct", DEFAULT))
        cfg = config(self.manager.state["profiles"][0], {**DEFAULT, "exclude": ["example.org"]})
        self.assertEqual(cfg["routing"]["rules"][0]["domain"], ["domain:example.org"])
        self.assertEqual(cfg["outbounds"][0]["protocol"], "socks")
        self.assertTrue(any(i["protocol"] == "tun" for i in cfg["inbounds"]))
        dns_in = next(i for i in cfg["inbounds"] if i["tag"] == "dns")
        self.assertEqual(dns_in["settings"]["address"], "9.9.9.9")
        self.assertEqual(cfg["dns"]["servers"][1], "https://9.9.9.9/dns-query")
        self.assertIn("domain:example.org", cfg["dns"]["servers"][0]["domains"])
        self.assertIn("domain:lan", cfg["dns"]["servers"][0]["domains"])
        self.assertIn("domain:home.arpa", cfg["dns"]["servers"][0]["domains"])

    def test_order_and_restore(self):
        a, b, c = self.ids
        self.driver.status = {"B": 30, "C": 20}
        self.assertEqual(self.api("connect", id=a)["active"], b)
        self.driver.status["A"] = 60
        self.manager.monitor()
        self.assertEqual(self.manager.active, b)
        self.api("settings", settings={"restore": True})
        self.manager.monitor()
        self.assertEqual(self.manager.active, a)
        self.driver.fails = True
        self.manager.monitor()
        self.assertEqual(self.manager.active, b)
        self.assertIn("lost", [e["kind"] for e in self.manager.state["events"]])
        self.assertNotIn("private", json.dumps(self.api("status")))
        self.assertEqual(self.manager.path.stat().st_mode & 0o777, 0o600)
        self.api("disconnect")
        self.assertFalse(self.driver.blocked)
        self.api("order", order=[c, b, a])
        self.assertEqual(self.api("status")["profiles"][0]["id"], c)

    def test_trace_fallback_keeps_the_same_path_and_checks_the_address(self):
        driver = Engine()
        driver.child = Process()
        good = b"ip=192.0.2.1\nloc=GB\n"
        for proxy in (None, (12345, "private")):
            with patch("engine.run", side_effect=[b"<html>not a trace</html>", good]) as request:
                self.assertEqual(driver.probe(proxy)["ip"], "192.0.2.1")
                self.assertEqual(request.call_count, 2)
                for call, url in zip(request.call_args_list, (PROBE, BACKUP_PROBE)):
                    args, body = call.args
                    self.assertIn(url.encode(), body)
                    self.assertNotIn("--insecure", args)
                    self.assertIn("--max-time", args)
                    self.assertNotIn("private", str(args))
                    if proxy:
                        self.assertIn(b"127.0.0.1:12345", body)
                        self.assertIn(b"check:private", body)
                    else:
                        self.assertEqual(call.kwargs["user"], PROBE_UID)
        with patch("engine.curl", return_value=good) as request:
            driver.probe()
            request.assert_called_once()

    def test_trace_failures_report_a_safe_reason_and_stay_blocked(self):
        driver = Engine()
        driver.child = Process()
        for code, reason in [(6, "dns"), (7, "network"), (22, "response"), (28, "timeout"), (60, "tls")]:
            with patch("engine.curl", side_effect=subprocess.CalledProcessError(code, "private")):
                with self.assertRaises(ProbeFailure) as problem:
                    driver.probe()
                self.assertEqual(problem.exception.kind, reason)
                self.assertNotIn("private", str(problem.exception))
        with patch.object(self.driver, "connect", side_effect=ProbeFailure("tls")):
            state = self.api("connect", id=self.ids[0])
        self.assertEqual(state["phase"], "failed")
        self.assertEqual(state["problem"], "UTR-636")
        self.assertEqual(state["problemKind"], "tls")
        self.assertEqual(state["profiles"][0]["problemKind"], "tls")
        self.assertTrue(self.driver.blocked)
        self.driver.status = {"A": 1}
        self.assertNotIn("problemKind", self.api("connect", id=self.ids[0]))
        self.assertNotIn("problemKind", self.api("status")["profiles"][0])

    def test_probes_do_not_accept_excluded_destinations_or_a_dead_tunnel(self):
        rules = firewall("tunnel", {**DEFAULT, "exclude": ["203.0.113.1"]})
        mark = f"meta skuid {PROBE_UID} tcp dport 443 counter meta mark set 0x7574 return"
        self.assertLess(rules.index(mark), rules.index("ip daddr 203.0.113.1/32 return"))
        self.assertIn(f"meta skuid {PROBE_UID} tcp dport 443 drop", firewall("blocked", DEFAULT))
        self.assertEqual(list(probe_urls({"exclude": ["*.Cloudflare.Com"]})), [BACKUP_PROBE])
        self.assertEqual(list(probe_urls({"exclude": ["1.1.1.0/24"]})), [PROBE])
        with self.assertRaisesRegex(Fault, "UTR-632"):
            self.api("settings", settings={"exclude": ["cloudflare.com", "1.1.1.1"]})
        with patch("engine.curl") as request:
            with self.assertRaisesRegex(Fault, "UTR-635"):
                Engine().probe()
            request.assert_not_called()
        with patch("engine.run", side_effect=OSError("nft")), self.assertRaisesRegex(Fault, "UTR-640"):
            Engine().offline(DEFAULT)

    def test_single_profile_retries_after_a_transient_outage(self):
        for key in self.ids[1:]:
            self.api("remove", id=key)
        self.driver.status = {"A": 10}
        self.manager.state["versionCheck"] = 2 ** 40
        self.api("connect", id=self.ids[0])
        for fallback in (True, False):
            self.api("settings", settings={"fallback": fallback})
            self.driver.fails = True
            self.manager.due = 0
            state = self.api("tick")
            self.assertEqual(state["active"], self.ids[0])
            self.assertEqual(state["phase"], "online")
            self.assertEqual(state["logs"][0]["kind"], "restored")
        self.driver.status = {}
        self.manager.due = 0
        self.assertEqual(self.api("tick")["phase"], "failed")
        self.assertTrue(self.driver.blocked)

    def test_saved_id_is_specific_to_the_save_response(self):
        state = self.api("save", profile={"link": "https://proxy.test"})
        key = state["savedId"]
        self.assertEqual(key, state["profiles"][-1]["id"])
        self.assertEqual(self.api("save", id=key, profile={"link": "https://updated.test"})["savedId"], key)
        self.assertNotIn("savedId", self.api("status"))

    def test_failed_write_does_not_change_connection_or_stop_monitor(self):
        self.manager.state["versionCheck"] = 2 ** 40
        self.driver.status = {"A": 10, "B": 20}
        self.api("connect", id=self.ids[0])
        before = self.manager.path.read_bytes()
        with patch("service.os.fsync", side_effect=OSError("private")):
            with self.assertRaisesRegex(Fault, "UTR-640"):
                self.api("connect", id=self.ids[1])
            self.assertEqual(self.manager.path.read_bytes(), before)
            self.assertEqual(self.api("status")["desired"], self.ids[0])
            self.assertEqual(self.manager.active, self.ids[0])
            self.assertTrue(self.manager.dirty)
            with self.assertRaisesRegex(Fault, "UTR-640"):
                self.api("tick")
        self.api("tick")
        self.assertFalse(self.manager.dirty)
        self.assertEqual(json.loads(self.manager.path.read_bytes())["desired"], self.ids[0])

    def test_partial_saved_settings_keep_the_block_on_restart(self):
        self.manager.state.update(settings={"interval": 180}, desired=self.ids[0])
        self.manager.persist()
        restarted = Manager(self.manager.path, self.driver)
        restarted.boot()
        self.assertTrue(self.driver.blocked)
        self.assertEqual(restarted.settings["interval"], 180)
        self.assertEqual(restarted.phase, "connecting")

    def test_unreadable_or_truncated_state_is_not_a_new_installation(self):
        with patch.object(Path, "read_text", side_effect=PermissionError()):
            with self.assertRaises(PermissionError):
                Manager(self.manager.path, self.driver)
        for data in ("[]", "{}", '{"profiles":[]}'):
            self.manager.path.write_text(data)
            with self.assertRaisesRegex(Fault, "UTR-640"):
                Manager(self.manager.path, self.driver)
            self.assertEqual(self.manager.path.read_text(), data)

    def test_boot_waits_for_a_valid_state_and_ready_monitor(self):
        folder = self.manager.path.parent
        data = self.manager.path.read_bytes()
        invalid = b'{"value":"private"'
        self.manager.path.write_bytes(invalid)
        log = StringIO()

        def repair(delay):
            self.assertEqual(delay, 2)
            self.assertTrue(self.driver.blocked)
            self.assertFalse(healthy())
            self.assertEqual(self.manager.path.read_bytes(), invalid)
            self.manager.path.write_bytes(data)

        with patch("engine.ROOT", folder), patch("service.CONTROL", folder / "test.sock"), \
                patch("engine.Engine", return_value=self.driver), patch("service.time.sleep", side_effect=repair), \
                redirect_stderr(log), start_server() as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                self.assertFalse(healthy())
                with patch.object(server.worker, "is_alive", return_value=True):
                    self.assertTrue(healthy())
            finally:
                server.shutdown()
                thread.join(2)
        self.assertIn("UTR-640", log.getvalue())
        self.assertNotIn("private", log.getvalue())

    def test_latency_and_restart(self):
        a, b, c = self.ids
        self.api("settings", settings=dict(strategy="latency"))
        self.driver.status = {"B": 45, "C": 15}
        self.assertEqual(self.api("connect", id=a)["active"], c)
        self.manager = Manager(self.manager.path, self.driver)
        self.manager.boot()
        self.assertTrue(self.driver.blocked)
        self.driver.status = {}
        self.manager.monitor()
        self.assertTrue(self.driver.blocked)
        self.assertEqual(self.manager.phase, "failed")
        self.api("settings", settings={"block": False, "automatic": False})
        self.assertFalse(self.driver.blocked)
        self.manager = Manager(self.manager.path, self.driver)
        self.manager.boot()
        self.assertIsNone(self.manager.state["desired"])

    def test_subscription_preserves_last_good_state(self):
        with patch("service.fetch_subscription", return_value=subscription("https://server.example:8080#node")):
            state = self.api("subscribe", name="Sub", hours=24, url="https://example.org/private")
            key = state["subscriptions"][0]["id"]
            self.assertEqual(len(state["profiles"]), 4)
            self.assertNotIn("private", json.dumps(state))
            self.assertEqual(self.api("refresh", id=key)["profiles"], state["profiles"])
        with patch("service.fetch_subscription", side_effect=ValueError()):
            with self.assertRaises(Fault):
                self.api("refresh", id=key)
        self.assertEqual(self.api("status")["profiles"], state["profiles"])
        self.assertTrue(self.api("status")["subscriptions"][0]["failed"])

    def test_inspect_and_edit_active_preserves_secret_and_reconnects(self):
        key = "12345678-1234-1234-1234-123456789abc"
        extra = json.dumps({"scMaxEachPostBytes": 1000000})
        link = (
            f"vless://{key}@edge.test:443?security=reality&type=xhttp&host=cdn.test"
            f"&path=%2Fx&mode=packet-up&sni=sni.test&fp=firefox&pbk=pubk&sid=abcd&spx=%2F&extra={extra}#XNode"
        )
        saved = self.api("save", profile={"link": link})
        pid = saved["profiles"][-1]["id"]
        self.driver.status["XNode"] = 18
        self.assertEqual(self.api("connect", id=pid)["active"], pid)

        inspected = self.api("inspect", id=pid)
        self.assertEqual(inspected["name"], "XNode")
        self.assertEqual(inspected["type"], "xray")
        self.assertEqual(inspected["mode"], "manual")
        self.assertEqual(inspected["hasSecret"], True)
        self.assertEqual(inspected["readonly"], False)
        self.assertNotIn(key, json.dumps(inspected))
        self.assertEqual(inspected["fields"]["network"], "xhttp")
        self.assertEqual(inspected["fields"]["path"], "/x")
        self.assertEqual(inspected["fields"]["mode"], "packet-up")
        self.assertEqual(inspected["fields"]["pbk"], "pubk")
        self.assertIn("scMaxEachPostBytes", inspected["fields"]["extra"])

        # Edit active profile leaving uuid blank: secret is preserved and tunnel reconnects immediately.
        updated_fields = {**inspected["fields"], "name": "XNode2", "path": "/x2", "uuid": ""}
        self.driver.status["XNode2"] = 12
        after = self.api("save", id=pid, profile=updated_fields)
        self.assertEqual(after["active"], pid)
        stored = self.manager.profile(pid)
        self.assertEqual(stored["name"], "XNode2")
        self.assertEqual(stored["outbound"]["settings"]["id"], key)
        self.assertNotIn("vnext", stored["outbound"]["settings"])
        self.assertEqual(stored["outbound"]["streamSettings"]["xhttpSettings"]["path"], "/x2")
        self.assertEqual(after["profiles"][-1]["latency"], 12)


if __name__ == "__main__":
    unittest.main()

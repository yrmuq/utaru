from base64 import b64encode
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from engine import config, firewall
from profiles import Fault, exceptions, parse_profile, subscription
from service import DEFAULT, Manager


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
        self.assertEqual(entries[0]["outbound"]["settings"]["vnext"][0]["users"][0]["flow"], "xtls-rprx-vision")
        self.assertEqual(entries[0]["outbound"]["streamSettings"]["realitySettings"]["publicKey"], "key")
        self.assertEqual(entries[1]["outbound"]["streamSettings"]["xhttpSettings"]["path"], "/stream")
        self.assertEqual(entries[3]["outbound"]["settings"]["servers"][0]["password"], "pass")
        with self.assertRaises(Fault):
            parse_profile({"json": '{"protocol":"freedom"}'})
        with self.assertRaises(Fault):
            parse_profile({"link": "vless://invalid"})
        self.assertEqual(parse_profile({"json": '{"protocol":"wireguard","settings":{}}'})["outbound"]["tag"], "upstream")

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
        self.assertEqual(stored["outbound"]["settings"]["vnext"][0]["users"][0]["id"], key)
        self.assertEqual(stored["outbound"]["streamSettings"]["xhttpSettings"]["path"], "/x2")
        self.assertEqual(after["profiles"][-1]["latency"], 12)


if __name__ == "__main__":
    unittest.main()

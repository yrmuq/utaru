"""Run in a disposable, offline Docker namespace with the released Xray binary."""
import ipaddress
import re
import socket
import socketserver
import subprocess as sp
import sys
import threading
import time

sys.path.insert(0, "/opt/utaru/scripts/proxy")
from engine import Engine, PROBE_UID, apply, run, stop
from profiles import parse_profile
from service import DEFAULT

engine = Engine()
version = sys.argv[1]
seen = []


class Upstream(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(4)
        head = self.rfile.read(2)
        if not head:
            return
        assert head[0] == 5
        self.rfile.read(head[1])
        self.wfile.write(b"\x05\x00")
        header = self.rfile.read(4)
        assert header[:2] == b"\x05\x01"
        if header[3] == 3:
            addr = self.rfile.read(self.rfile.read(1)[0]).decode()
        else:
            addr = str(ipaddress.ip_address(self.rfile.read(4 if header[3] == 1 else 16)))
        port = int.from_bytes(self.rfile.read(2), "big")
        seen.append((addr, port))
        self.wfile.write(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")
        if self.rfile.readline().startswith(b"GET"):
            self.wfile.write(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\nvia-tun\n")


def request():
    return run(["curl", "-qsSf", "--max-time", "5", "http://198.51.100.5:8090/"])


def rejected():
    rules = run(["nft", "list", "chain", "inet", "utaru", "prevent_fallback"])
    return int(re.search(rb"counter packets (\d+)", rules).group(1))


def network():
    # A dummy route keeps the test fully offline and permits the first route lookup.
    run(["ip", "link", "add", "dummy0", "type", "dummy"])
    run(["ip", "addr", "add", "192.0.2.1/24", "dev", "dummy0"])
    run(["ip", "link", "set", "dummy0", "up"])
    run(["ip", "route", "add", "default", "dev", "dummy0"])
    settings = {**DEFAULT, "exclude": ["example.org", "203.0.113.1", "2001:db8::/32"]}
    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Upstream) as socks:
        threading.Thread(target=socks.serve_forever, daemon=True).start()
        profile = parse_profile({"link": f"socks5://127.0.0.1:{socks.server_address[1]}"})
        engine.spawn(version, profile, settings, validate=True)
        engine.offline(settings)
        engine.child = engine.spawn(version, profile, settings)
        time.sleep(.5)
        assert engine.child.poll() is None
        apply("tunnel", settings)
        assert request() == b"via-tun\n"
        assert ("198.51.100.5", 8090) in seen
        # Probe connections must go through the TUN even if DNS returned a bypassed address.
        assert run(["curl", "-qsSf", "--max-time", "5", "http://203.0.113.1:443/"],
                   user=PROBE_UID, group=PROBE_UID, extra_groups=[]) == b"via-tun\n"
        assert ("203.0.113.1", 443) in seen
        assert rejected() == 0
        engine.child.kill()
        engine.child.wait()
        try:
            request()
        except sp.CalledProcessError:
            assert rejected() > 0, "direct packets did not reach the fallback guard"
        else:
            raise AssertionError("traffic unexpectedly survived tunnel loss")
        engine.offline(settings)
        engine.offline(settings, direct=True)
        assert b"table inet utaru" not in run(["nft", "list", "tables"])
        print("Verified Xray TUN, SOCKS5, firewall and disconnect in an offline namespace.")


try:
    network()
except Exception as error:
    if isinstance(error, sp.CalledProcessError):
        print(error.stderr.decode(), file=sys.stderr)
    print("SOCKS requests", seen)
    for cmd in (["ip", "-s", "link"], ["ip", "rule"], ["ip", "route", "show", "table", "all"], ["nft", "list", "ruleset"]):
        sp.run(cmd, check=False)
    raise
finally:
    stop(engine.child)

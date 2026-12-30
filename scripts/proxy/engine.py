"""Utaru owns routing in the shared network namespace. Xray only receives a TUN descriptor."""
import fcntl
import hashlib
import io
import ipaddress
import json
import os
import platform
import re
import secrets
import socket
import struct
import subprocess as sp
import time
import zipfile
from pathlib import Path

from profiles import Fault, check, exceptions, normalize_outbound

ROOT = Path("/var/lib/utaru-proxy")
UID = 19000
PROBE_UID = 19001
PROBE = "https://www.cloudflare.com/cdn-cgi/trace"
BACKUP_PROBE = "https://1.1.1.1/cdn-cgi/trace"
LOCAL = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "fc00::/7", "fe80::/10"]
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/nonexistent"}


def run(args, data=None, timeout=15, **kw):
    return sp.run(args, input=data, stdout=sp.PIPE, stderr=sp.PIPE, timeout=timeout, check=True, **kw).stdout


def curl(url, *, limit, timeout, proxy=None, resolve=None, redirects=False, tunnel=False):
    args = ["curl", "-q", "-g", "-fsS", "--max-time", str(timeout), "--connect-timeout", "6",
            "--max-filesize", str(limit), "--proto", "=https", "--user-agent", "Utaru-Proxy"]
    if redirects:
        args += ["--location", "--max-redirs", "4", "--proto-redir", "=https"]
    if resolve:
        args += ["--resolve", resolve]
    config = "url = " + json.dumps(url) + "\n"
    if proxy:
        config += 'proxy = "http://127.0.0.1:%d"\nproxy-user = "check:%s"\n' % proxy
    identity = dict(user=PROBE_UID, group=PROBE_UID, extra_groups=[], cwd="/") if tunnel else {}
    return run([*args, "--config", "-"], config.encode(), timeout=timeout + 2, env=ENV, **identity)


def release():
    data = json.loads(curl("https://api.github.com/repos/XTLS/Xray-core/releases/latest", limit=2097152, timeout=15))
    version = data["tag_name"]
    check(re.fullmatch(r"v\d+\.\d+\.\d+", version) and not data["prerelease"] and not data["draft"], 633)
    arch = {"x86_64": "64", "aarch64": "arm64-v8a"}[platform.machine()]
    name = f"Xray-linux-{arch}.zip"
    digest = next(item["digest"] for item in data["assets"] if item["name"] == name)
    check(re.fullmatch(r"sha256:[0-9a-f]{64}", digest or ""), 633)
    return version, name, digest


def install():
    version, name, digest = release()
    data = curl(f"https://github.com/XTLS/Xray-core/releases/download/{version}/{name}",
                limit=67108864, timeout=100, redirects=True)
    check("sha256:" + hashlib.sha256(data).hexdigest() == digest, 633)
    directory = ROOT / "bin"
    directory.mkdir(exist_ok=True)
    directory.chmod(0o711)
    tmp = directory / "download"
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            check(archive.getinfo("xray").file_size < 160 * 1024 * 1024, 633)
            tmp.write_bytes(archive.read("xray"))
        tmp.chmod(0o755)
        actual = run([tmp, "version"], user=UID, group=UID, extra_groups=[], env=ENV).decode().split()[1]
        check("v" + actual == version, 633)
        tmp.replace(directory / version)
        return version
    finally:
        tmp.unlink(missing_ok=True)


def firewall(mode, settings):
    reset = "add table inet utaru\ndelete table inet utaru\n"
    if mode == "direct":
        return reset
    ips, _ = exceptions(settings["exclude"])
    if settings["local"]:
        ips += LOCAL
    bypass = ""
    for ip in sorted(set(ips)):
        family = "ip6" if ":" in ip else "ip"
        bypass += f"  {family} daddr {ip} return\n"
    dns = ""
    guard = ""
    dns_guard = ""
    if settings["dns"]:
        if mode == "tunnel":
            dns = f""" chain dns {{
  type nat hook output priority -110; policy accept;
  meta skuid != {UID} meta l4proto {{ tcp, udp }} th dport 53 redirect to :1053
 }}
"""
            guard = "meta l4proto { tcp, udp } th dport 53 return"
            dns_guard = f"meta skuid != {UID} ct direction original meta l4proto {{ tcp, udp }} th dport 53 drop"
        else:
            guard = "meta l4proto { tcp, udp } th dport 53 drop"
    # POSTROUTING sees the final interface after OUTPUT policy routing.
    route = "counter meta mark set 0x7574" if mode == "tunnel" else "drop"
    return reset + f"""table inet utaru {{
{dns} chain outbound {{
  type route hook output priority mangle; policy accept;
  meta skuid {UID} return
  ct direction reply return
  {guard}
  meta skuid {PROBE_UID} tcp dport 443 {route}{" return" if mode == "tunnel" else ""}
  oifname "lo" return
{bypass}  {route}
 }}
 chain prevent_fallback {{
  type filter hook postrouting priority filter; policy accept;
  {dns_guard}
  meta mark 0x7574 oifname != "utaru0" counter drop
 }}
}}
"""


def apply(mode, settings):
    try:
        run(["nft", "-f", "-"], firewall(mode, settings).encode())
    except (OSError, sp.SubprocessError):
        raise Fault(640) from None


def tun():
    fd = os.open("/dev/net/tun", os.O_RDWR)
    try:
        fcntl.ioctl(fd, 0x400454ca, struct.pack("16sH22x", b"utaru0", 0x1001))
        run(["ip", "link", "set", "utaru0", "mtu", "1400", "up"])
        for family in ("-4", "-6"):
            disabled = Path("/proc/sys/net/ipv6/conf/utaru0/disable_ipv6")
            if family == "-6" and (not disabled.exists() or disabled.read_text().strip() == "1"):
                continue
            prefix = ["ip", family]
            run(prefix + ["route", "replace", "default", "dev", "utaru0", "table", "7574"])
            if b"fwmark 0x7574 lookup 7574" not in run(prefix + ["rule", "show"]):
                run(prefix + ["rule", "add", "pref", "100", "fwmark", "0x7574", "lookup", "7574"])
        return fd
    except Exception:
        os.close(fd)
        raise


def config(profile, settings, proxy=None):
    out = {"log": {"loglevel": "none"}, "outbounds": [normalize_outbound(profile["outbound"])]}
    if proxy:
        port, token = proxy
        out["inbounds"] = [{"listen": "127.0.0.1", "port": port, "protocol": "http",
                            "settings": {"accounts": [{"user": "check", "pass": token}]}}]
        return out
    out["inbounds"] = [{"protocol": "tun", "tag": "traffic", "settings": {"name": "utaru0", "mtu": 1400},
                        "sniffing": {"enabled": True, "destOverride": ["http", "tls", "quic"], "routeOnly": True}}]
    rules = []
    _, names = exceptions(settings["exclude"])
    if names:
        out["outbounds"].append({"tag": "bypass", "protocol": "freedom"})
        rules.append({"type": "field", "domain": names, "inboundTag": ["traffic"], "outboundTag": "bypass"})
    if settings["dns"]:
        out["inbounds"].append({"protocol": "dokodemo-door", "listen": "127.0.0.1", "port": 1053, "tag": "dns",
                                "settings": {"address": "9.9.9.9", "port": 53, "network": "tcp,udp"}})
        out["outbounds"].append({"protocol": "dns", "tag": "resolver", "settings": {"rules": [
            {"action": "hijack", "qType": "1,28"}, {"action": "return", "rCode": 0}]}})
        local_domains = [
            "regexp:^[^.]+$", "domain:local", "domain:lan", "domain:home",
            "domain:home.arpa", "domain:internal", "domain:localhost", *names,
        ]
        out["dns"] = {"servers": [{"address": "localhost", "domains": local_domains,
                                    "skipFallback": True}, "https://9.9.9.9/dns-query"]}
        rules.append({"type": "field", "inboundTag": ["dns"], "outboundTag": "resolver"})
    if rules:
        out["routing"] = {"rules": rules}
    return out


def stop(child):
    if child is not None and child.poll() is None:
        child.terminate()
        try:
            child.wait(3)
        except sp.TimeoutExpired:
            child.kill()
            child.wait()


class ProbeFailure(Fault):
    def __init__(self, kind):
        super().__init__(636)
        self.kind = kind


def probe_urls(settings):
    # Domain exceptions are also evaluated by Xray after a packet enters the tunnel.
    ips, domains = exceptions(settings["exclude"])
    suffixes = tuple("." + d.removeprefix("domain:").lower().rstrip(".") for d in domains)
    if not ".www.cloudflare.com".endswith(suffixes):
        yield PROBE
    address = ipaddress.ip_address("1.1.1.1")
    if not ".1.1.1.1".endswith(suffixes) and not any(address in ipaddress.ip_network(ip) for ip in ips):
        yield BACKUP_PROBE


class Engine:
    child = None
    urls = (PROBE, BACKUP_PROBE)

    def binary(self, version):
        check(version and re.fullmatch(r"v\d+\.\d+\.\d+", version), 634)
        path = ROOT / "bin" / version
        check(path.is_file(), 634)
        return path

    def spawn(self, version, profile, settings, proxy=None, validate=False):
        args = [self.binary(version), "run", "-config", "stdin:"]
        data = json.dumps(config(profile, settings, proxy)).encode()
        kw = dict(user=UID, group=UID, extra_groups=[], cwd="/", env=ENV.copy())
        if validate:
            try:
                run(args + ["-test"], data, **kw)
            except (OSError, sp.SubprocessError):
                raise Fault(635) from None
            return
        fd = None
        if not proxy:
            try:
                fd = tun()
            except (OSError, sp.SubprocessError):
                raise Fault(640) from None
            kw.update(pass_fds=(fd,))
            kw["env"]["XRAY_TUN_FD"] = str(fd)
        try:
            child = sp.Popen(args, stdin=sp.PIPE, stdout=sp.DEVNULL, stderr=sp.DEVNULL, **kw)
        finally:
            if fd is not None:
                os.close(fd)
        try:
            with child.stdin:
                child.stdin.write(data)
            return child
        except Exception:
            stop(child)
            raise

    def probe(self, proxy=None):
        failures = []
        urls = (PROBE, BACKUP_PROBE) if proxy else self.urls
        check(urls, 632)
        for url in urls:
            if not proxy:
                check(self.child is not None and self.child.poll() is None, 635)
            start = time.monotonic()
            try:
                text = curl(url, limit=65536, timeout=6, proxy=proxy, tunnel=not proxy).decode()
                info = dict(line.split("=", 1) for line in text.splitlines() if "=" in line)
                ip = str(ipaddress.ip_address(info["ip"]))
            except sp.CalledProcessError as error:
                failures.append({6: "dns", 22: "response", 28: "timeout", 35: "tls",
                                 60: "tls", 77: "tls"}.get(error.returncode, "network"))
            except (TimeoutError, sp.TimeoutExpired):
                failures.append("timeout")
            except (ValueError, KeyError):
                failures.append("response")
            except OSError:
                failures.append("network")
            else:
                if not proxy:
                    check(self.child.poll() is None, 635)
                return dict(ip=ip, country=info.get("loc", "")[:2],
                            latency=round(1000 * (time.monotonic() - start)), checked=int(time.time()))
        raise ProbeFailure(failures[0])

    def test(self, version, profile, settings):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            proxy = (sock.getsockname()[1], secrets.token_hex(24))
        child = self.spawn(version, profile, settings, proxy)
        try:
            for _ in range(60):
                check(child.poll() is None, 635)
                try:
                    socket.create_connection(("127.0.0.1", proxy[0]), timeout=.2).close()
                    return self.probe(proxy)
                except ConnectionRefusedError:
                    time.sleep(.05)
            raise Fault(636)
        finally:
            stop(child)

    def offline(self, settings, direct=False):
        apply("direct" if direct or not settings["block"] else "blocked", settings)
        stop(self.child)
        self.child = None

    def connect(self, version, profile, settings):
        self.offline(settings)
        try:
            self.urls = tuple(probe_urls(settings))
            check(self.urls, 632)
            self.child = self.spawn(version, profile, settings)
            time.sleep(.25)
            check(self.child.poll() is None, 635)
            apply("tunnel", settings)
            return self.probe()
        except Exception:
            self.offline(settings)
            raise

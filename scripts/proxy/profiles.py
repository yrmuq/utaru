"""Client profiles. The tunnel, local listeners and policy always belong to Utaru."""
import base64
import ipaddress
import json
import re
from urllib.parse import parse_qsl, unquote, urlsplit

TRANSPORTS = {
    "raw": "rawSettings", "tcp": "tcpSettings", "ws": "wsSettings", "grpc": "grpcSettings",
    "xhttp": "xhttpSettings", "httpupgrade": "httpupgradeSettings", "kcp": "kcpSettings",
}
PROTOCOLS = ("vless", "vmess", "trojan", "shadowsocks", "socks", "http")


class Fault(Exception):
    def __init__(self, number):
        self.code = f"UTR-{number}"
        super().__init__(self.code)


def check(valid, error=631):
    if not valid:
        raise Fault(error)


def decode(s):
    return base64.b64decode(s.strip() + "===", altchars=b"-_").decode("utf-8-sig")


def hostname(s):
    try:
        return str(ipaddress.ip_address(s))
    except ValueError:
        check(isinstance(s, str) and len(s) <= 253 and all(
            re.fullmatch(r"[a-zA-Z0-9_-]{1,63}", part) for part in s.rstrip(".").split(".")))
        return s


def exceptions(values):
    check(isinstance(values, list) and len(values) <= 256, 632)
    ips, names = [], []
    for value in values:
        check(isinstance(value, str) and "%" not in value, 632)
        try:
            ips.append(str(ipaddress.ip_network(value, strict=False)))
        except ValueError:
            try:
                names.append("domain:" + hostname(value.removeprefix("*.")))
            except (Fault, AttributeError):
                raise Fault(632) from None
    return ips, names


def stream(f):
    transport = f.get("network") or "raw"
    security = f.get("security") or "none"
    check(transport in TRANSPORTS and security in ("none", "tls", "reality"))
    config = {"network": transport, "security": security}
    if security != "none":
        tls = {"serverName": f.get("sni") or f["address"]}
        if f.get("fp"):
            tls["fingerprint"] = f["fp"]
        if security == "reality":
            check(f.get("pbk"))
            tls.update(publicKey=f["pbk"], shortId=f.get("sid", ""), spiderX=f.get("spx", ""),
                       fingerprint=f.get("fp") or "chrome")
            if f.get("pqv"):
                tls["mldsa65Verify"] = f["pqv"]
        elif f.get("alpn"):
            tls["alpn"] = [s.strip() for s in f["alpn"].split(",")]
        config[security + "Settings"] = tls
    extra = {}
    if transport in ("xhttp", "ws", "httpupgrade"):
        extra.update(path=f.get("path") or "/", host=f.get("host") or "")
        if transport == "xhttp":
            extra["mode"] = f.get("mode") or "auto"
            if f.get("extra"):
                extra["extra"] = json.loads(f["extra"])
    elif transport == "grpc":
        extra.update(serviceName=f.get("serviceName") or f.get("path", ""), multiMode=f.get("mode") == "multi",
                     authority=f.get("authority", ""))
    elif transport == "kcp" and f.get("seed"):
        extra["seed"] = f["seed"]
    if extra:
        config[TRANSPORTS[transport]] = extra
    return config


def manual(f):
    protocol = f["protocol"]
    check(protocol in PROTOCOLS)
    server = {"address": hostname(f["address"].strip("[]")), "port": int(f["port"])}
    check(0 < server["port"] <= 65535)
    secret = f.get("password", "")
    if protocol in ("vless", "vmess"):
        check(f.get("uuid"))
        user = {"id": f["uuid"]}
        if protocol == "vless":
            user.update(flow=f.get("flow", ""), encryption=f.get("encryption") or "none")
        else:
            user.update(security=f.get("cipher") or "auto", alterId=int(f.get("aid") or 0))
        server["users"] = [user]
        settings = {"vnext": [server]}
    else:
        if protocol in ("socks", "http"):
            if f.get("username") or secret:
                server["users"] = [{"user": f.get("username", ""), "pass": secret}]
        else:
            check(secret)
            server["password"] = secret
            if protocol == "shadowsocks":
                server["method"] = f["cipher"]
        settings = {"servers": [server]}
    return {"protocol": protocol, "settings": settings, "streamSettings": stream(f)}


def share(link):
    url = urlsplit(link.strip())
    name = unquote(url.fragment)
    scheme = url.scheme
    if scheme == "vmess" and not url.username:
        v = json.loads(decode(link.split("://", 1)[1].split("#")[0]))
        return v.get("ps") or name, dict(protocol="vmess", address=v["add"], port=v["port"], uuid=v["id"],
            cipher=v.get("scy"), aid=v.get("aid"), network=v.get("net"), host=v.get("host"), path=v.get("path"),
            security=v.get("tls"), sni=v.get("sni"), fp=v.get("fp"), alpn=v.get("alpn"))
    if scheme == "ss":
        if not url.username:
            url = urlsplit("ss://" + decode(url.netloc + url.path))
        check(not url.query or "plugin=" not in url.query)
        method, password = (unquote(url.username), unquote(url.password)) if url.password is not None else (
            decode(unquote(url.username)).split(":", 1))
        return name, dict(protocol="shadowsocks", cipher=method, password=password, address=url.hostname, port=url.port)
    check(scheme in ("vless", "trojan", "vmess", "socks5", "http", "https"))
    q = dict(parse_qsl(url.query))
    f = {k: q[k] for k in ("sni", "fp", "pbk", "sid", "spx", "alpn", "flow", "host", "path", "mode", "pqv",
         "serviceName", "authority", "seed", "extra", "encryption", "security") if k in q}
    f.update(protocol={"socks5": "socks", "https": "http"}.get(scheme, scheme), address=url.hostname,
             port=url.port or (443 if scheme == "https" else 80 if scheme == "http" else None),
             network=q.get("type") or "raw")
    if scheme == "https":
        f["security"] = "tls"
    if scheme in ("vless", "vmess"):
        f["uuid"] = unquote(url.username or "")
    elif scheme == "trojan":
        f["password"] = unquote(url.username or "")
        f.setdefault("security", "tls")
    else:
        f.update(username=unquote(url.username or ""), password=unquote(url.password or ""))
    return name, f


def parse_profile(source):
    try:
        name = source.get("name", "").strip()
        if source.get("link"):
            title, f = share(source["link"])
            name = name or title
            outbound = manual(f)
        elif source.get("json"):
            raw = json.loads(source["json"])
            if "outbounds" in raw:
                check(len(raw["outbounds"]) == 1)
                raw = raw["outbounds"][0]
            check(isinstance(raw, dict) and isinstance(raw.get("protocol"), str))
            keys = {key.lower() for key in raw}
            check(len(keys) == len(raw) and not keys.intersection({"inbounds", "proxysettings", "sendthrough"}))
            check(not re.search(r'"dialerproxy"\s*:', json.dumps(raw), re.I))
            check(raw["protocol"].lower() not in ("freedom", "direct", "blackhole", "block", "dns", "loopback"))
            outbound = raw
        else:
            outbound = manual(source)
        name = name or outbound["protocol"].upper()
        check(len(name) <= 120 and name.isprintable() and len(json.dumps(outbound)) < 131072)
        return {"name": name, "outbound": {**outbound, "tag": "upstream"}}
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, OverflowError, RecursionError):
        raise Fault(631) from None


def subscription(text):
    text = text.strip().lstrip("\ufeff")
    if "://" not in text and not text.startswith(("[", "{")):
        text = decode(text)
    if text.lstrip().startswith(("[", "{")):
        data = json.loads(text)
        if isinstance(data, dict):
            data = data.get("outbounds", [data])
        sources = [{"name": item.get("remarks") or item.get("tag", ""), "json": json.dumps(item)}
                   for item in data if item.get("protocol") not in ("freedom", "blackhole", "dns")]
    else:
        sources = [{"link": line.strip()} for line in text.splitlines() if line.strip() and not line.startswith("#")]
    check(0 < len(sources) <= 256, 637)
    return [parse_profile(item) for item in sources]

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


def _stored_secret(existing, protocol):
    if not existing:
        return ""
    outbound = existing.get("outbound") or {}
    old_proto = (outbound.get("protocol") or "").lower()
    settings = outbound.get("settings") or {}
    if protocol in ("vless", "vmess") and old_proto in ("vless", "vmess"):
        vnext = settings.get("vnext") or []
        users = (vnext[0].get("users") or []) if vnext else []
        return users[0].get("id", "") if users else ""
    if protocol in ("trojan", "shadowsocks") and old_proto in ("trojan", "shadowsocks"):
        servers = settings.get("servers") or []
        return servers[0].get("password", "") if servers else ""
    if protocol in ("socks", "http") and old_proto in ("socks", "http"):
        servers = settings.get("servers") or []
        users = (servers[0].get("users") or []) if servers else []
        return users[0].get("pass", "") if users else ""
    return ""


def _redact_json(value):
    if isinstance(value, dict):
        return {k: ("" if k.lower() in ("password", "pass", "id", "secretkey", "privatekey") and isinstance(v, str)
                    else _redact_json(v)) for k, v in value.items()}
    if isinstance(value, list):
        return [_redact_json(v) for v in value]
    return value


def describe_profile(profile):
    outbound = profile.get("outbound") or {}
    protocol = (outbound.get("protocol") or "").lower()
    readonly = bool(profile.get("sub"))
    stream_cfg = outbound.get("streamSettings") or {}
    network = stream_cfg.get("network") or "raw"
    security = stream_cfg.get("security") or "none"
    settings = outbound.get("settings") or {}
    manual_ok = protocol in PROTOCOLS and network in TRANSPORTS and security in ("none", "tls", "reality")
    if manual_ok:
        try:
            fields = {"protocol": protocol, "network": network, "security": security}
            if protocol in ("vless", "vmess"):
                server = settings["vnext"][0]
                user = server["users"][0]
                fields["address"] = str(server["address"])
                fields["port"] = str(server["port"])
                has_secret = bool(user.get("id"))
                if protocol == "vless":
                    fields["flow"] = user.get("flow", "")
                    fields["encryption"] = user.get("encryption") or "none"
                else:
                    fields["cipher"] = user.get("security") or "auto"
                    fields["aid"] = str(user.get("alterId") or 0)
            else:
                server = settings["servers"][0]
                fields["address"] = str(server["address"])
                fields["port"] = str(server["port"])
                if protocol in ("socks", "http"):
                    user = (server.get("users") or [{}])[0]
                    fields["username"] = user.get("user", "")
                    has_secret = bool(user.get("pass"))
                else:
                    has_secret = bool(server.get("password"))
                    if protocol == "shadowsocks":
                        fields["cipher"] = server.get("method", "")
            if security == "tls":
                tls = stream_cfg.get("tlsSettings") or {}
                fields["sni"] = tls.get("serverName", "")
                fields["fp"] = tls.get("fingerprint", "")
                fields["alpn"] = ",".join(tls.get("alpn") or [])
            elif security == "reality":
                rel = stream_cfg.get("realitySettings") or {}
                fields["sni"] = rel.get("serverName", "")
                fields["fp"] = rel.get("fingerprint", "")
                fields["pbk"] = rel.get("publicKey", "")
                fields["sid"] = rel.get("shortId", "")
                fields["spx"] = rel.get("spiderX", "")
                fields["pqv"] = rel.get("mldsa65Verify", "")
            if network in ("xhttp", "ws", "httpupgrade"):
                net = stream_cfg.get(TRANSPORTS[network]) or {}
                fields["host"] = net.get("host", "")
                fields["path"] = net.get("path") or "/"
                if network == "xhttp":
                    fields["mode"] = net.get("mode") or "auto"
                    if "extra" in net and net["extra"] is not None:
                        fields["extra"] = json.dumps(net["extra"], ensure_ascii=False)
            elif network == "grpc":
                net = stream_cfg.get("grpcSettings") or {}
                fields["serviceName"] = net.get("serviceName", "")
                fields["authority"] = net.get("authority", "")
                fields["mode"] = "multi" if net.get("multiMode") else "gun"
            elif network == "kcp":
                net = stream_cfg.get("kcpSettings") or {}
                fields["seed"] = net.get("seed", "")
            return {
                "id": profile.get("id", ""),
                "name": profile["name"],
                "readonly": readonly,
                "type": protocol if protocol in ("socks", "http") else "xray",
                "mode": "manual",
                "hasSecret": has_secret,
                "fields": fields,
            }
        except (KeyError, IndexError, TypeError, AttributeError):
            pass
    clean = {k: v for k, v in _redact_json(outbound).items() if k != "tag"}
    return {
        "id": profile.get("id", ""),
        "name": profile["name"],
        "readonly": readonly,
        "type": "xray",
        "mode": "json",
        "hasSecret": True,
        "json": json.dumps(clean, indent=2, ensure_ascii=False),
    }


def parse_profile(source, existing=None):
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
            merged = dict(source)
            proto = merged.get("protocol")
            if existing and proto in PROTOCOLS:
                saved = _stored_secret(existing, proto)
                if saved:
                    if proto in ("vless", "vmess") and not merged.get("uuid"):
                        merged["uuid"] = saved
                    elif proto in ("trojan", "shadowsocks") and not merged.get("password"):
                        merged["password"] = saved
                    elif proto in ("socks", "http") and not merged.get("password") and (
                        merged.get("username") or not (existing.get("outbound", {}).get("settings", {}).get("servers", [{}])[0].get("users") or [{}])[0].get("user")
                    ):
                        merged["password"] = saved
            outbound = manual(merged)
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

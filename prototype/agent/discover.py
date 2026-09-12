"""
Recorder discovery — what is actually at that address?

Discovery has two jobs:
1. diagnose a recorder at a known address; and
2. find likely recorders on the local LAN when the address is not known.

The site PC may be multi-homed (for example Wi-Fi for internet plus Ethernet
for CCTV). The network sweep therefore MUST consider every usable local IPv4
interface, not only the interface Windows would use for the internet.

Outbound TCP connects only. Nothing is sent beyond an HTTP GET /.
"""

from __future__ import annotations

import ipaddress
import re
import socket
import ssl
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from urllib.parse import urlparse

CONNECT_TIMEOUT = 1.5
READ_TIMEOUT = 3.0

# Ports worth trying, and why. Order is display order.
PORTS: list[tuple[int, str, str]] = [
    (80,    "http",  "standard web interface"),
    (8080,  "http",  "common alternate web port"),
    (8000,  "http",  "Hikvision SDK / alternate web"),
    (81,    "http",  "alternate web"),
    (88,    "http",  "alternate web"),
    (8081,  "http",  "alternate web"),
    (443,   "https", "HTTPS web interface"),
    (8443,  "https", "alternate HTTPS"),
    (37777, "tcp",   "Dahua SDK port"),
    (37778, "tcp",   "Dahua SDK (UDP twin)"),
    (34567, "tcp",   "Xiongmai / XMEye - NOT SUPPORTED"),
    (9000,  "tcp",   "Xiongmai variant - NOT SUPPORTED"),
    (554,   "tcp",   "RTSP video stream"),
]

VENDOR_HINTS = [
    (re.compile(r"hikvision|DS-|webs", re.I),        "Hikvision (or HiLook)"),
    (re.compile(r"dahua|DH-|NVR\d{4}", re.I),        "Dahua (or CP Plus / Imou)"),
    (re.compile(r"uniview|unv", re.I),               "Uniview"),
    (re.compile(r"tiandy", re.I),                    "Tiandy"),
    (re.compile(r"xiongmai|xmeye|netsurveillance", re.I),
                                                     "Xiongmai - NOT SUPPORTED"),
    (re.compile(r"boa|thttpd|lighttpd", re.I),       "generic embedded web server"),
]


@dataclass
class PortResult:
    port: int
    kind: str
    note: str
    open: bool
    status: int | None = None
    server: str | None = None
    title: str | None = None
    vendor_guess: str | None = None
    detail: str | None = None


def host_of(target: str) -> str:
    """Accept a bare IP, a host, or a full URL."""
    t = target.strip()
    if "://" in t:
        return urlparse(t).hostname or t
    return t.split("/")[0].split(":")[0]


def _http_probe(host: str, port: int, tls: bool) -> tuple:
    """One GET / with no auth. Returns (status, server, title, snippet)."""
    raw = b""
    try:
        sock = socket.create_connection((host, port), timeout=CONNECT_TIMEOUT)
        if tls:
            ctx = ssl.create_default_context()
            # Recorders ship self-signed certs as a rule. We are reading a
            # banner to identify the box, not trusting it with anything.
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            sock = ctx.wrap_socket(sock, server_hostname=host)
        sock.settimeout(READ_TIMEOUT)
        sock.sendall(f"GET / HTTP/1.1\r\nHost: {host}\r\n"
                     f"User-Agent: WatchLog-Discover\r\n"
                     f"Connection: close\r\n\r\n".encode())
        while len(raw) < 8192:
            chunk = sock.recv(4096)
            if not chunk:
                break
            raw += chunk
        sock.close()
    except Exception:                                    # noqa: BLE001
        return None, None, None, raw.decode("utf-8", "replace")

    text = raw.decode("utf-8", "replace")
    status = None
    m = re.match(r"HTTP/\d\.\d\s+(\d{3})", text)
    if m:
        status = int(m.group(1))
    server = None
    m = re.search(r"^Server:\s*(.+)$", text, re.I | re.M)
    if m:
        server = m.group(1).strip()
    m = re.search(r"^WWW-Authenticate:\s*(.+)$", text, re.I | re.M)
    auth = None
    if m:
        rm = re.search(r'realm="([^"]*)"', m.group(1))
        auth = f"realm {rm.group(1)}" if rm else m.group(1).strip()[:60]
    title = None
    m = re.search(r"<title[^>]*>(.*?)</title>", text, re.I | re.S)
    if m:
        title = re.sub(r"\s+", " ", m.group(1)).strip()[:60]
    return status, server, (title or auth), text[:400]


def _guess(*blobs) -> str | None:
    parts = [(b.decode("utf-8", "replace") if isinstance(b, (bytes, bytearray))
              else str(b)) for b in blobs if b]
    joined = " ".join(parts)
    for rx, name in VENDOR_HINTS:
        if rx.search(joined):
            return name
    return None


def scan_port(host: str, port: int, kind: str, note: str) -> PortResult:
    res = PortResult(port=port, kind=kind, note=note, open=False)
    try:
        with socket.create_connection((host, port), timeout=CONNECT_TIMEOUT):
            res.open = True
    except Exception:                                    # noqa: BLE001
        return res

    if kind in ("http", "https"):
        status, server, title, snippet = _http_probe(host, port, kind == "https")
        res.status, res.server, res.title = status, server, title
        res.vendor_guess = _guess(server, title, snippet)
    return res


# A short list for sweeping a whole subnet. These ports catch the recorder
# families WatchLog supports, plus common unsupported devices so setup can
# explain what it found instead of returning an empty screen.
SWEEP_PORTS = [80, 8000, 8080, 554, 37777, 34567]
SWEEP_TIMEOUT = 0.4
MAX_AUTO_SUBNETS = 8


def _usable_ipv4(value: str | None) -> str | None:
    """Return a normalized host IPv4 suitable for local discovery."""
    if not value:
        return None
    try:
        addr = ipaddress.ip_address(value.split("%", 1)[0])
    except ValueError:
        return None
    if not isinstance(addr, ipaddress.IPv4Address):
        return None
    if addr.is_unspecified or addr.is_loopback or addr.is_multicast:
        return None
    return str(addr)


def local_ipv4s() -> list[str]:
    """Return every usable local IPv4 we can discover, default-route first.

    The previous implementation returned only the interface Windows selected
    for an internet route. On a very common CCTV topology (Wi-Fi -> internet,
    Ethernet -> recorder LAN) that makes the TCP fallback scan the wrong /24
    whenever ONVIF multicast is unavailable or blocked.

    `getaddrinfo(hostname)` is stdlib and on Windows normally exposes all bound
    IPv4 interfaces. The UDP-route address remains first for compatibility and
    deterministic ordering. No packet is sent by UDP connect().
    """
    found: list[str] = []

    def add(value):
        ip = _usable_ipv4(value)
        if ip and ip not in found:
            found.append(ip)

    # Default-route interface first.
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(("8.8.8.8", 80))
            add(s.getsockname()[0])
        finally:
            s.close()
    except Exception:                                    # noqa: BLE001
        pass

    # Then every IPv4 Windows/Python reports for this host (typically Wi-Fi,
    # Ethernet, USB Ethernet, VPN/virtual adapters, etc.).
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            add(info[4][0])
    except Exception:                                    # noqa: BLE001
        pass

    return found


def local_ipv4() -> str | None:
    """Backward-compatible single-address helper (default/preferred address)."""
    addresses = local_ipv4s()
    return addresses[0] if addresses else None


def _sweep_bases(subnet: str | None = None) -> tuple[list[str], list[str]]:
    """Resolve explicit or automatic /24 bases. Pure enough for unit tests."""
    if subnet:
        host = host_of(subnet)
        parts = host.split(".")
        if len(parts) < 3 or not all(p.isdigit() and 0 <= int(p) <= 255 for p in parts[:3]):
            return [], []
        return [".".join(parts[:3])], []

    addresses = local_ipv4s()
    bases: list[str] = []
    for ip in addresses:
        base = ".".join(ip.split(".")[:3])
        if base not in bases:
            bases.append(base)
        if len(bases) >= MAX_AUTO_SUBNETS:
            break
    return bases, addresses


def sweep(subnet: str | None = None, log=print) -> list[tuple[str, list[int]]]:
    """Find likely recorders on all relevant local /24 networks.

    Returns [(ip, [open ports]), ...]. If `subnet` is supplied only that /24 is
    scanned. Otherwise every deduplicated /24 represented by a usable local IPv4
    is scanned, preventing Wi-Fi from hiding a recorder on the Ethernet CCTV LAN.
    """
    bases, addresses = _sweep_bases(subnet)
    if not bases:
        log("  could not work out this PC's local network; enter the recorder's local IP address manually")
        return []

    if addresses:
        log("  local IPv4 interfaces: " + ", ".join(addresses))
    log("  sweeping " + ", ".join(f"{base}.1-254" for base in bases) +
        " on ports " + ", ".join(str(p) for p in SWEEP_PORTS) + " ...")

    def probe(args):
        ip, port = args
        try:
            with socket.create_connection((ip, port), timeout=SWEEP_TIMEOUT):
                return ip, port
        except Exception:                                # noqa: BLE001
            return None

    targets = [(f"{base}.{h}", p)
               for base in bases
               for h in range(1, 255)
               for p in SWEEP_PORTS]
    found: dict[str, set[int]] = {}
    with ThreadPoolExecutor(max_workers=256) as pool:
        for hit in pool.map(probe, targets):
            if hit:
                found.setdefault(hit[0], set()).add(hit[1])

    def ip_key(item):
        return tuple(int(x) for x in item[0].split("."))

    return [(ip, sorted(ports)) for ip, ports in sorted(found.items(), key=ip_key)]


def sweep_report(hits: list[tuple[str, list[int]]], log=print) -> None:
    if not hits:
        log("")
        log("  Nothing on the scanned local networks answered on any recorder port.")
        log("  The recorder may be on another network, switched off, or using an unusual port.")
        log("")
        return

    log("")
    log("  ADDRESS            OPEN PORTS        LOOKS LIKE")
    log("  -------            ----------        ----------")
    candidates = []
    for ip, ports in hits:
        ports = sorted(ports)
        guess = ""
        if 37777 in ports:
            guess = "Dahua-family recorder"
        elif 34567 in ports:
            guess = "Xiongmai recorder - NOT SUPPORTED"
        elif 554 in ports:
            guess = "something streaming video (camera or recorder)"
        elif ports == [80]:
            guess = "web device - could be the router"
        if 37777 in ports or 34567 in ports or 554 in ports:
            candidates.append((ip, ports, guess))
        log(f"  {ip:<18} {', '.join(str(p) for p in ports):<17} {guess}")

    log("")
    if candidates:
        log("  LIKELY RECORDER(S)")
        for ip, ports, _guess_text in candidates:
            web = [p for p in ports if p in (80, 8000, 8080)]
            if web:
                log(f"    {ip} - set  nvr_url = http://{ip}:{web[0]}"
                    + ("  (port 80 is the default)" if web[0] == 80 else ""))
                if web[0] == 80:
                    log(f"           or simply  nvr_url = http://{ip}")
            else:
                log(f"    {ip} - recorder is there, but no web port is open.")
                log("           Enable HTTP on it: Main Menu > Network > Port")
        log("")
    else:
        log("  Nothing looks like a recorder. The devices above are probably the router and PCs.")
        log("")


def scan(target: str, log=print) -> list[PortResult]:
    host = host_of(target)
    log(f"\n  scanning {host} on {len(PORTS)} common recorder ports...\n")
    with ThreadPoolExecutor(max_workers=13) as pool:
        return list(pool.map(lambda p: scan_port(host, p[0], p[1], p[2]), PORTS))


def report(host: str, results: list[PortResult], log=print) -> None:
    openp = [r for r in results if r.open]
    if not openp:
        log(f"  NOTHING is listening on {host} on any port we tried.\n")
        log("  Check that the address is the recorder's local address, this PC is on the same LAN,")
        log("  and outbound LAN traffic is not being blocked by endpoint security.")
        return

    log("  PORT   STATE   WHAT ANSWERED")
    log("  ----   -----   -------------")
    for r in results:
        if not r.open:
            continue
        bits = []
        if r.status is not None:
            bits.append(f"HTTP {r.status}")
        if r.server:
            bits.append(r.server)
        if r.title:
            bits.append(f'"{r.title}"')
        log(f"  {r.port:<6} open    {' | '.join(bits) or r.note}")
        if r.vendor_guess:
            log(f"         {'':6}  looks like: {r.vendor_guess}")

    log("")
    web = [r for r in openp if r.kind in ("http", "https") and r.status]
    unsupported = [r for r in openp if r.port in (34567, 9000)]
    dahua_sdk = [r for r in openp if r.port in (37777, 37778)]

    if dahua_sdk and not web:
        log("  WHAT TO DO NEXT")
        log("    Dahua-family SDK is reachable, but no HTTP/HTTPS interface answered.")
        log("    Read the recorder's HTTP port under Network > Port and use that local web address.")
        log("    Do NOT use :37777 as nvr_url; it is a binary SDK port, not HTTP.")
        log("")
        return

    if web:
        best = web[0]
        scheme = "https" if best.kind == "https" else "http"
        log("  WHAT TO DO NEXT")
        if best.port in (80, 443):
            log("    A web interface answered on the standard port. If the driver still cannot sign in,")
            log("    verify the recorder username/password and model support.")
        else:
            log(f"    Use nvr_url = {scheme}://{host}:{best.port}")
    elif unsupported:
        log("  WHAT TO DO NEXT")
        log("    A Xiongmai/XMEye-style device answered; this family is not currently supported.")
    else:
        log("  WHAT TO DO NEXT")
        log("    Something is listening but no web interface answered. Enable HTTP/HTTPS on the recorder.")
    log("")

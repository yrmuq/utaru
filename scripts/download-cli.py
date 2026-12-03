"""Relay the installer download meter without mixing progress into curl's stdout."""

import json
import os
import re
import subprocess
import sys

stage = sys.argv[1]
start, end = (10, 22) if stage == "bootstrap" else (24, 86)
factors = {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3}


def speed(value):
    match = re.fullmatch(r"(\d+(?:\.\d+)?)([kmg]?)", value.lower())
    return round(float(match[1]) * factors[match[2]]) if match else 0


def emit(percent, rate=0):
    print("UTARU_INSTALL " + json.dumps(
        {"stage": stage, "percent": percent, "speed": rate}), file=sys.stderr, flush=True)


emit(start)
with subprocess.Popen(
    ["/usr/bin/curl", *sys.argv[2:], "--no-silent", "--no-progress-bar"],
    stderr=subprocess.PIPE, env={**os.environ, "LC_ALL": "C"},
) as curl:
    pending = ""
    for chunk in iter(lambda: os.read(curl.stderr.fileno(), 4096), b""):
        pending += chunk.decode("utf-8", errors="replace")
        lines = re.split(r"[\r\n]", pending)
        pending = lines.pop()
        for line in lines:
            fields = line.split()
            if len(fields) == 12 and fields[0].isdigit() and fields[2].isdigit():
                fraction = min(int(fields[2]), 100) / 100
                emit(round(start + (end - start) * fraction), speed(fields[-1]) or speed(fields[6]))
            elif line.startswith("curl:"):
                print(line, file=sys.stderr)
    code = curl.wait()
    if pending.startswith("curl:"):
        print(pending, file=sys.stderr)

if code == 0:
    emit(end)
raise SystemExit(code)

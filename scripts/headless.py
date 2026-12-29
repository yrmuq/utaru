import signal
import subprocess
import sys

from children import close_children, supervise_children

supervise_children()
child = None
try:
    child = subprocess.Popen(sys.argv[1:])
    # Forward an explicit user interrupt. SIGTERM still stops the entire tree immediately.
    signal.signal(signal.SIGINT, lambda *_: child.send_signal(signal.SIGINT))
    status = child.wait()
finally:
    close_children(child.pid if child else None)

raise SystemExit(status if status >= 0 else 128 - status)

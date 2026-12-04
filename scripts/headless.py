import subprocess
import sys

from children import close_children, supervise_children

supervise_children()
child = subprocess.Popen(sys.argv[1:])
try:
    status = child.wait()
finally:
    close_children(child.pid)

raise SystemExit(status if status >= 0 else 128 - status)

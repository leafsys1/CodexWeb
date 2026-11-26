#!/usr/bin/env python3
"""Private one-command terminal for agy acp --login. No terminal logging."""
import errno
import os
import pty
import select
import signal
import sys
import termios

pid, fd = pty.fork()
if pid == 0:
    flags = termios.tcgetattr(sys.stdin.fileno())
    flags[3] &= ~(termios.ECHO | termios.ECHONL)
    termios.tcsetattr(sys.stdin.fileno(), termios.TCSANOW, flags)
    os.execv(sys.argv[1], [sys.argv[1], "acp", "--login"])

def stop(_sig, _frame):
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass

signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
try:
    stdin_open = True
    while True:
        ready, _, _ = select.select([fd] + ([0] if stdin_open else []), [], [], 1)
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except OSError as e:
                if e.errno == errno.EIO:
                    break
                raise
            if not data:
                break
            os.write(1, data)
        if 0 in ready:
            data = os.read(0, 8192)
            if data:
                os.write(fd, data)
            else:
                stdin_open = False
        done, status = os.waitpid(pid, os.WNOHANG)
        if done:
            sys.exit(os.waitstatus_to_exitcode(status))
finally:
    os.close(fd)
try:
    _, status = os.waitpid(pid, 0)
    sys.exit(os.waitstatus_to_exitcode(status))
except ChildProcessError:
    pass

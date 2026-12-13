#!/usr/bin/env python3
"""delegate launcher: start / supervise / cancel one detached agent-CLI job.

A job lives in <jobsDir>/<id>/ : spec.json (no secrets), stdin.txt (the prompt when the CLI reads stdin),
out.log, err.log, pid (the child's), exit (JSON, written when the child ends), cancelled (marker).
Children are launched with every variable matching spec.strip removed from the environment first, so a
router token or base URL in the parent's environment never reaches a CLI that should use its own login.
Secrets named in spec.envFromFile are read from their files here, at launch, and never stored.
"""
import json, os, shutil, signal, subprocess, sys, time


def _write(path, text):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        f.write(text)
    os.replace(tmp, path)


def start():
    spec = json.load(sys.stdin)
    d = os.path.join(os.path.expanduser(spec["jobsDir"]), spec["id"])
    os.makedirs(d, mode=0o700, exist_ok=True)
    spec["dir"] = d
    _write(os.path.join(d, "spec.json"), json.dumps(spec))
    if spec.get("stdin") is not None:
        _write(os.path.join(d, "stdin.txt"), spec["stdin"])
    p = subprocess.Popen(
        [sys.executable, os.path.abspath(__file__), "supervise", d],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True, close_fds=True,
    )
    print(json.dumps({"supervisor": p.pid, "dir": d}))


def supervise(d):
    spec = json.load(open(os.path.join(d, "spec.json")))
    strip = tuple(spec.get("strip") or [])
    env = {k: v for k, v in os.environ.items() if not k.startswith(strip)} if strip else dict(os.environ)
    env.update(spec.get("env") or {})
    # A delegated agent that loads this mod must not delegate again: the mod registers nothing at depth > 0.
    env["DELEGATE_DEPTH"] = str(int(os.environ.get("DELEGATE_DEPTH") or 0) + 1)
    err = open(os.path.join(d, "err.log"), "ab")

    def finish(code, sig=None, note=None):
        if note:
            err.write((note + "\n").encode())
            err.flush()
        _write(os.path.join(d, "exit"), json.dumps({"code": code, "signal": sig, "endedAt": time.time()}))

    for var, path in (spec.get("envFromFile") or {}).items():
        try:
            env[var] = open(os.path.expanduser(path)).read().strip()
        except OSError as e:
            return finish(126, note=f"delegate: cannot read the secret file for {var}: {e.strerror}")
    argv = list(spec["argv"])
    if not os.path.isabs(argv[0]):
        home = os.path.expanduser("~")
        extra = [f"{home}/.local/bin", f"{home}/.opencode/bin", "/opt/homebrew/bin", "/usr/local/bin"]
        found = shutil.which(argv[0], path=os.pathsep.join(extra + [env.get("PATH", "")]))
        if found:
            argv[0] = found
    out = open(os.path.join(d, "out.log"), "ab")
    sin =open(os.path.join(d, "stdin.txt"), "rb") if spec.get("stdin") is not None else subprocess.DEVNULL
    try:
        child = subprocess.Popen(
            argv, cwd=spec.get("cwd") or None, env=env,
            stdin=sin, stdout=out, stderr=err, start_new_session=True,
        )
    except OSError as e:
        return finish(127, note=f"delegate: cannot start {argv[0]}: {e.strerror}")
    _write(os.path.join(d, "pid"), str(child.pid))
    rc = child.wait()
    if rc < 0:
        finish(None, signal.Signals(-rc).name)
    else:
        finish(rc)


def _descendants(root):
    """Every live descendant of root, found before anything is killed (children re-parent once their parent dies)."""
    try:
        rows = subprocess.run(["/bin/ps", "-A", "-o", "pid=,ppid="], capture_output=True, text=True, timeout=10).stdout.split()
    except (OSError, subprocess.SubprocessError):
        return []
    kids = {}
    for pid, ppid in zip(rows[0::2], rows[1::2]):
        kids.setdefault(int(ppid), []).append(int(pid))
    out, todo = [], [root]
    while todo:
        for c in kids.get(todo.pop(), []):
            out.append(c)
            todo.append(c)
    return out


def cancel(d):
    open(os.path.join(d, "cancelled"), "w").close()
    try:
        pid = int(open(os.path.join(d, "pid")).read())
    except (OSError, ValueError):
        print(json.dumps({"cancelled": False, "why": "no pid"}))
        return
    tree = _descendants(pid)

    def sig(s):
        for target in [pid] + tree:
            try:
                os.kill(target, s)
            except (ProcessLookupError, PermissionError):
                pass
        try:
            os.killpg(pid, s)
        except (ProcessLookupError, PermissionError):
            pass

    sig(signal.SIGTERM)
    for _ in range(30):
        time.sleep(0.1)
        if not any(_alive(p) for p in [pid] + tree):
            break
    else:
        sig(signal.SIGKILL)
    print(json.dumps({"cancelled": True, "processes": 1 + len(tree)}))


def _alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def alive(d):
    try:
        pid = int(open(os.path.join(d, "pid")).read())
        os.kill(pid, 0)
        print("1")
    except (OSError, ValueError):
        print("0")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "start":
        start()
    elif cmd == "supervise":
        supervise(sys.argv[2])
    elif cmd == "cancel":
        cancel(sys.argv[2])
    elif cmd == "alive":
        alive(sys.argv[2])
    else:
        sys.exit("usage: delegate.py start|supervise|cancel|alive")

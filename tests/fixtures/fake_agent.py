#!/usr/bin/env python3
"""A stand-in for `claude -p --input-format stream-json --replay-user-messages`.
Default: one turn per user line, in order. --merge: lines that arrive during a turn are read at once and answered
by that turn's single result, like the real CLI. --turn N: seconds a turn takes."""
import json, queue, sys, threading, time

turn = 0.5
merge = "--merge" in sys.argv
if "--turn" in sys.argv:
    turn = float(sys.argv[sys.argv.index("--turn") + 1])
replay_delay = float(sys.argv[sys.argv.index("--replay-delay") + 1]) if "--replay-delay" in sys.argv else 0.0
lock = threading.Lock()
turns_done = 0


def emit(o):
    with lock:
        sys.stdout.write(json.dumps(o) + "\n")
        sys.stdout.flush()


emit({"type": "system", "subtype": "init", "session_id": "s-fake", "model": "fake-1"})
q = queue.Queue()


def reader():
    for line in sys.stdin:
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if m.get("type") == "user":
            if merge:
                emit({"type": "user", "isReplay": True, "uuid": m.get("uuid"), "message": m["message"]})
            q.put(m)
        elif m.get("type") == "control_request":
            emit({"type": "control_response", "response": {"subtype": "success", "request_id": m.get("request_id")}})
    q.put(None)


threading.Thread(target=reader, daemon=True).start()
while True:
    m = q.get()
    if m is None:
        break
    texts = [m["message"]["content"]]
    if not merge:
        if turns_done:
            time.sleep(replay_delay)
        emit({"type": "user", "isReplay": True, "uuid": m.get("uuid"), "message": m["message"]})
    emit({"type": "assistant", "message": {"content": [{"type": "text", "text": "working on: " + texts[0][:40]}]}})
    end = time.time() + turn
    while time.time() < end:
        time.sleep(0.05)
        while merge:
            try:
                extra = q.get_nowait()
            except queue.Empty:
                break
            if extra is None:
                q.put(None)
                break
            texts.append(extra["message"]["content"])
    emit({"type": "result", "result": "answer to: " + " | ".join(texts), "session_id": "s-fake", "is_error": False, "queued_turn_count": q.qsize() if not merge else 0})
    turns_done += 1

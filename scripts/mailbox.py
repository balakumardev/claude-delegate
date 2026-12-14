#!/usr/bin/env python3
"""teammate: the mailbox a delegated agent uses to talk to its parent and to the other agents of the team.

A stdio MCP server (newline-delimited JSON-RPC), standard library only, started by the delegated CLI itself
from the MCP config the mod hands it:  mailbox.py --job-dir <this job's folder>
It reads and writes the job folders the launcher keeps (see scripts/delegate.py): messages to this job are
in its inbox.jsonl, messages from it go to its outbox.jsonl (for the parent) or into a teammate's inbox.
Tools: send_message, check_inbox, list_teammates.
"""
import json, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import delegate as core  # noqa: E402

VERSION = "0.1.0"
WAIT_CAP = 45  # an MCP tool call is cut off by some hosts after 60 s


def _job_dir():
    for i, a in enumerate(sys.argv):
        if a == "--job-dir" and i + 1 < len(sys.argv):
            return os.path.abspath(sys.argv[i + 1])
    sys.exit("mailbox: --job-dir is required")


DIR = _job_dir()
SPEC = core._read_json(os.path.join(DIR, "spec.json"), {})
ME = SPEC.get("name") or SPEC.get("id") or os.path.basename(DIR)
JOBS_DIR = os.path.dirname(DIR)
TEAM = SPEC.get("team")

TOOLS = [
    {
        "name": "send_message",
        "description": (
            "Send a message to the agent that started you (to: \"parent\"), to a teammate by name or job id, or to everyone (to: \"all\"). "
            "Use it to ask a question you cannot answer yourself, to report something the parent should know before you finish, "
            "or to hand a teammate what it needs. Keep it short and self-contained. With wait_seconds the call waits for a reply "
            "(up to %d) and returns it. Your final answer needs no message: just finish." % WAIT_CAP
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "to": {"type": "string", "description": "\"parent\", a teammate name or job id, or \"all\"."},
                "text": {"type": "string", "description": "The message."},
                "wait_seconds": {"type": "number", "description": "Wait this long for a reply."},
            },
            "required": ["to", "text"],
        },
    },
    {
        "name": "check_inbox",
        "description": (
            "Read the messages sent to you that you have not seen yet (from the parent or a teammate). Call it between major steps "
            "of a long task: the parent may have changed the plan. With wait_seconds it waits for one (up to %d)." % WAIT_CAP
        ),
        "inputSchema": {"type": "object", "properties": {"wait_seconds": {"type": "number"}}},
        "annotations": {"readOnlyHint": False},
    },
    {
        "name": "list_teammates",
        "description": "List the other agents on your team: name, job id and whether each is running, idle or finished.",
        "inputSchema": {"type": "object", "properties": {}},
    },
]


def _unseen():
    """Inbox messages neither written to this agent's stdin nor read through check_inbox."""
    gone = max(core._read_int(os.path.join(DIR, "inbox.live")), core._read_int(os.path.join(DIR, "inbox.read")))
    return core.read_messages(os.path.join(DIR, "inbox.jsonl"), gone)


def _render(msgs):
    return "\n\n".join(core.format_incoming(m) for m in msgs)


def _mark_read(msgs):
    if msgs:
        core._write(os.path.join(DIR, "inbox.read"), str(max(m["seq"] for m in msgs)))


def _take():
    """Unseen messages, marked read in the same step: the launcher reads the same cursors under the same lock, so it
    cannot write a message to stdin between this reading it and marking it."""
    with core._Lock(DIR):
        got = _unseen()
        _mark_read(got)
        return got


def _wait_for_new(secs):
    """Messages that arrive within secs seconds, already marked read. While waiting, an `inbox.hold` marker tells the
    launcher not to also write them to the agent's stdin: the answer comes back as this tool's result, once."""
    end = time.time() + min(WAIT_CAP, max(0, float(secs or 0)))
    got = _take()
    if got or time.time() >= end:
        return got
    hold = os.path.join(DIR, "inbox.hold")
    try:
        while True:
            core._write(hold, str(time.time()))  # refreshed: the launcher ignores a hold older than a minute
            got = _take()  # marked read before the hold is released, or the launcher could deliver it again
            if got or time.time() >= end:
                return got
            time.sleep(0.3)
    finally:
        try:
            os.remove(hold)
        except OSError:
            pass


def _with_pending(text):
    """Whatever else is waiting rides along on every answer, so an agent without live input still sees it."""
    got = _take()
    if not got:
        return text
    return text + "\n\nNew messages for you:\n" + _render(got)


def send_message(a):
    to = str(a.get("to") or "").strip()
    text = str(a.get("text") or "").strip()
    if not to or not text:
        return "send_message needs both `to` and `text`.", True
    wait = a.get("wait_seconds") or 0
    if to in ("parent", "lead", "main"):
        with core._Lock(DIR):
            m = core._append_message(DIR, "outbox", {"from": ME, "to": "parent", "text": text, "ask": bool(wait)})
        note = "Sent to the parent (message %d)." % m["seq"]
    else:
        # The outbox keeps a copy so the parent can read what the team is saying.
        r = core.send({"jobsDir": JOBS_DIR, "team": TEAM, "to": to, "from": ME, "fromId": SPEC.get("id"), "text": text})
        ok = [x for x in r["results"] if x.get("ok")]
        if not ok:
            known = ", ".join("%s (%s)" % (j["name"] or j["id"], j["state"]) for j in r["known"] if j["id"] != SPEC.get("id")) or "nobody else"
            return "Nobody received it: no running teammate matches \"%s\". Teammates: %s." % (to, known), True
        with core._Lock(DIR):
            core._append_message(DIR, "outbox", {"from": ME, "to": to, "text": text, "ask": False})
        note = "Delivered to %s." % ", ".join(x["name"] or x["id"] for x in ok)
    if wait:
        got = _wait_for_new(wait)
        if got:
            return note + "\n\nReply:\n" + _render(got), False
        return note + " No reply yet; call check_inbox later.", False
    return _with_pending(note), False


def check_inbox(a):
    got = _wait_for_new(a.get("wait_seconds") or 0)
    if not got:
        return "No new messages.", False
    return _render(got), False


def list_teammates(_a):
    rows = [j for j in core.roster(JOBS_DIR, TEAM) if j["id"] != SPEC.get("id")]
    if not rows:
        return _with_pending("You are the only agent on this team besides the parent."), False
    lines = ["%s  (job %s, %s) %s" % (j["name"] or "(unnamed)", j["id"], j["agent"], j["state"]) for j in rows]
    return _with_pending("Teammates:\n" + "\n".join(lines)), False


HANDLERS = {"send_message": send_message, "check_inbox": check_inbox, "list_teammates": list_teammates}


def reply(msg_id, result=None, error=None):
    m = {"jsonrpc": "2.0", "id": msg_id}
    if error is not None:
        m["error"] = error
    else:
        m["result"] = result
    sys.stdout.write(json.dumps(m) + "\n")
    sys.stdout.flush()


def handle(msg):
    mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
    if method == "initialize":
        return reply(mid, {
            "protocolVersion": params.get("protocolVersion") or "2025-06-18",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "teammate", "version": VERSION},
        })
    if method == "ping":
        return reply(mid, {})
    if method == "tools/list":
        return reply(mid, {"tools": TOOLS})
    if method == "tools/call":
        fn = HANDLERS.get(params.get("name"))
        if not fn:
            return reply(mid, error={"code": -32602, "message": "unknown tool %s" % params.get("name")})
        try:
            text, is_error = fn(params.get("arguments") or {})
        except Exception as e:  # a bad call must not kill the server
            text, is_error = "internal error: %s" % e, True
        return reply(mid, {"content": [{"type": "text", "text": text}], "isError": is_error})
    if mid is not None and method:
        return reply(mid, error={"code": -32601, "message": "method not found: %s" % method})


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            handle(json.loads(line))
        except ValueError:
            continue


if __name__ == "__main__":
    main()

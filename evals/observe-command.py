"""Measure visible command output in a benchmark, not model usage.

Use one log per fresh independent worker. Route shell reads, edits and checks
through this wrapper. Record only sizes, labels, return codes and elapsed time;
neither arguments nor output contents are retained. Run no model commands.
"""
import argparse
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

import tiktoken

LIMIT = 12_500
LABELS = {"read", "search", "edit", "check", "other"}


def append(log, event):
    with log.open("a", encoding="utf-8") as file:
        file.write(json.dumps(event, ensure_ascii=False) + "\n")


def events(log):
    return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--log", required=True, type=Path)
    parser.add_argument("action", choices=["start", "run", "finish", "report"])
    parser.add_argument("args", nargs=argparse.REMAINDER)
    opts = parser.parse_args()
    log = opts.log
    action = opts.action
    if action == "start":
        if opts.args:
            parser.error("start takes no extra arguments")
        with log.open("x", encoding="utf-8") as file:
            file.write(json.dumps({"type": "start", "time": time.time()}) + "\n")
        return 0
    rows = events(log)
    if not rows or rows[0].get("type") != "start":
        parser.error("missing start event")
    if action == "report":
        if opts.args:
            parser.error("report takes no extra arguments")
        commands = [row for row in rows if row["type"] == "command"]
        print(json.dumps({
            "finished": rows[-1]["type"] == "finish",
            "commands": len(commands),
            "returned_tokens_estimate": sum(row["returned_tokens"] for row in commands),
            "read_search_tokens_estimate": sum(row["returned_tokens"] for row in commands if row["kind"] in {"read", "search"}),
            "returned_bytes": sum(row["returned_bytes"] for row in commands),
            "truncated_commands": sum(row["truncated"] for row in commands),
            "observed_seconds": round(rows[-1]["time"] - rows[0]["time"], 2),
        }, ensure_ascii=False))
        return 0
    if rows[-1]["type"] == "finish":
        parser.error("measurement already finished")
    if action == "finish":
        if opts.args:
            parser.error("finish takes no extra arguments")
        append(log, {"type": "finish", "time": time.time()})
        return 0
    if len(opts.args) < 3 or opts.args[0] not in LABELS or opts.args[1] != "--":
        parser.error("run LABEL -- command args")
    kind, _, *command = opts.args
    encoding = tiktoken.get_encoding("o200k_base")
    start = time.time()
    try:
        process = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=240)
        raw, code = process.stdout, process.returncode
    except subprocess.TimeoutExpired as error:
        raw = (error.stdout or b"") + b"\n[command timed out]\n"
        code = 124
    except OSError as error:
        raw = (str(error) + "\n").encode()
        code = 127
    visible = raw if len(raw) <= LIMIT else raw[: LIMIT // 2] + b"\n[output truncated by measurement harness]\n" + raw[-LIMIT // 2 :]
    text = visible.decode("utf-8", "replace")
    encoded = text.encode("utf-8")
    append(log, {
        "type": "command",
        "kind": kind,
        "time": start,
        "duration_s": round(time.time() - start, 3),
        "returncode": code,
        "returned_bytes": len(encoded),
        "returned_tokens": len(encoding.encode_ordinary(text)),
        "full_bytes": len(raw),
        "truncated": len(raw) > LIMIT,
        "output_hash": hashlib.sha256(encoded).hexdigest(),
    })
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()
    return code if 0 <= code <= 255 else 1


if __name__ == "__main__":
    sys.exit(main())

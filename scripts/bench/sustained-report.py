"""Summarize the private daemon's measured turns, excluding warmup and shutdown."""

import json
import math
import sys
from pathlib import Path


def distribution(xs):
    values = sorted(xs)
    if not values:
        return None
    if any(not math.isfinite(x) or x < 0 for x in values):
        raise ValueError("invalid sample")
    return {f"p{p}": round(values[len(values) * p // 100], 3) for p in (50, 95, 99)}


def poll_summary(polls, budget, renderer, turns):
    if not polls:
        raise ValueError("missing observer requests")
    requests = [t for t in turns if t["detail"]["kind"] in ("context", "request")]
    queue, draw, response = [], [], []
    # A timed-out context can leave the mailbox during a subsequent poll.
    # Preserve every response time, but never assign ambiguous turns to it.
    ambiguous = 0
    misses = 0
    for poll in polls:
        if poll.get("timeout") or poll.get("ok") is False:
            misses += 1
            continue
        if "start" not in poll and not turns:
            # Early window captures have durations but no host trace.
            response.append(poll["ms"])
            continue
        pair = [
            t["detail"] for t in requests if poll["start"] <= t["ms"] <= poll["end"]
        ]
        response.append(poll["end"] - poll["start"])
        if any(t["renderer"] != renderer for t in pair):
            raise ValueError(f"wrong renderer for {poll}")
        if [t["kind"] for t in pair] != ["context", "request"]:
            if misses or not turns:
                ambiguous += 1
                continue
            raise ValueError(f"cannot attribute poll to {renderer}: {poll} {pair}")
        queue.append(sum(t["queuedMs"] for t in pair))
        draw.append(pair[-1]["turnMs"])
    if turns and not misses and len(requests) != len(response) * 2:
        raise ValueError("unattributed requests")
    return {
        "timeouts": misses,
        "ambiguous": ambiguous,
        "deadlineMisses": misses + sum(ms > budget for ms in response),
        "queueMs": distribution(queue),
        "requestTurnMs": distribution(draw),
        "responseMs": distribution(response),
        "maxMs": round(max(response), 3) if response else None,
    }


def report(directory):
    data = json.loads((directory / "observations.json").read_text())
    start, end = data["start"], data["end"]
    seconds = (end - start) / 1000
    if seconds <= 0 or not data["polls"]:
        raise ValueError("empty measurement")
    a = "main~webkit" if data["engine"] == "webkit" else "main"
    b = a if data["binding"] == "shared" else ("probe" if a == "main" else "main")
    processes = {}
    turns = []
    (daemon,) = directory.glob("daemon-*.jsonl")
    for file in [daemon, *sorted(directory.glob("renderer-*.jsonl"))]:
        rows = [json.loads(line) for line in file.read_text().splitlines()]
        if file == daemon:
            turns = [
                e
                for row in rows
                for e in row["events"]
                if e["channel"] == "cc-candybar.renderer.turn"
                and start <= e["ms"] < end
            ]
        samples = [r for r in rows if start <= r["ms"] < end]
        if len(samples) < 2:
            raise ValueError(f"no complete CPU interval in {file}")

        def cpu(left, right):
            us = sum(right["cpu"].values()) - sum(left["cpu"].values())
            return us / (right["ms"] - left["ms"]) / 10

        processes[file.stem] = {
            "corePct": round(cpu(samples[0], samples[-1]), 2),
            "intervalPct": distribution(
                cpu(x, y) for x, y in zip(samples, samples[1:])
            ),
            "peakMiB": round(max(r["rss"] for r in samples) / 2**20, 1),
            "midMiB": round(samples[len(samples) // 2]["rss"] / 2**20, 1),
            "rssMiB": [round(r["rss"] / 2**20, 1) for r in (samples[0], samples[-1])],
        }
    # Only a unique new WebKit candidate present at both endpoints can be
    # estimated. A process seen only at the end cannot cover the interval.
    for p in data["initial"]:
        if p["name"] == "node":
            continue
        matches = [
            q for q in data["final"] if q["pid"] == p["pid"] and q["name"] == p["name"]
        ]
        if (
            len(matches) != 1
            or sum(r["name"] == p["name"] for r in data["initial"]) != 1
        ):
            continue
        (q,) = matches
        processes[p["name"]] = {
            "corePct": round((q["cpuMs"] - p["cpuMs"]) / seconds / 10, 2),
            "rssMiB": [round(r["rssKiB"] / 1024, 1) for r in (p, q)],
        }
    active = [t for t in turns if t["detail"]["frames"]]
    if any(t["detail"]["renderer"] != a for t in active):
        raise ValueError("unexpected feed renderer")
    if not turns:
        raise ValueError("no renderer turns recorded")
    frames = data["received"]
    if data["motion"] != "idle" and (not active or not frames):
        raise ValueError("no feed activity")
    return {
        "seconds": round(seconds, 3),
        "polls": len(data["polls"]),
        **poll_summary(data["polls"], data["budgetMs"], b, turns),
        "drawn": sum(t["detail"]["frames"] for t in active),
        "feedTurnMs": distribution(t["detail"]["turnMs"] for t in active),
        "changed": sum(f["changed"] for f in frames),
        "feedHopMs": distribution(t["detail"]["hopMs"] for t in active),
        "received": len(frames),
        "fps": round(len(frames) / seconds, 2),
        "gapMs": distribution(y["ms"] - x["ms"] for x, y in zip(frames, frames[1:])),
        "KiBps": round(sum(f["bytes"] for f in frames) / seconds / 1024, 1),
        "processes": processes,
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("supply one or more completed run directories")
    directories = list(map(Path, sys.argv[1:]))
    if len({p.name for p in directories}) != len(directories):
        sys.exit("give each run directory a unique name")
    print(json.dumps({p.name: report(p) for p in directories}, indent=2))

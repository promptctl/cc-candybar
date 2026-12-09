"""Reduce a visible-window run. Raw capture and callback clocks stay distinct."""
import json
import math
import sys
from pathlib import Path


def records(file):
    with file.open() as lines:
        return [json.loads(line) for line in lines]


def distribution(values):
    if not values:
        return None
    ordered = sorted(values)
    return {
        "n": len(values),
        **{f"p{q}": ordered[math.ceil(len(values) * q / 100) - 1] for q in (50, 95, 99)},
        "max": ordered[-1],
    }


def intervals(times):
    return [b - a for a, b in zip(times, times[1:])]


def summarize(directory):
    events = records(directory / "trace.jsonl")
    stats = json.loads((directory / "stats.json").read_text())
    begin, = [e for e in events if e["kind"] == "begin"]
    end, = [e for e in events if e["kind"] == "end"]
    start, stop = begin["receivedMs"], end["receivedMs"]
    seconds = (stop - start) / 1000
    display, = [e for e in events if e["kind"] == "display"]
    offset = display["clockOffsetMs"]
    during = [e for e in events if start <= e["receivedMs"] <= stop]
    sent = {e["revision"]: e for e in events if e["kind"] == "send"}
    acknowledged = {e["revision"]: e for e in events if e["kind"] == "presented"}
    offers = [e for e in during if e["kind"] == "offer"]
    sends = [e for e in during if e["kind"] == "send"]
    captures = [e for e in events if e["kind"] == "compositor"]
    def captured_at(e):
        return e["ms"] + offset if "ms" in e else e["receivedMs"]
    timed_captures = [e for e in captures if start <= captured_at(e) <= stop]
    shown = {}
    last_seen = 0
    for event in captures:
        rev = event.get("revision")
        if rev is None:
            continue
        if rev not in sent or rev <= 0:
            raise ValueError(f"capture names an unknown revision {rev}")
        when = event["ms"] + offset
        if when < sent[rev]["receivedMs"] - 1 or when > event["receivedMs"] + display["maxInterval"] * 1000 + 1:
            raise ValueError(f"display clock did not bracket revision {rev}")
        if rev < last_seen:
            raise ValueError(f"compositor revisions went backwards at {rev}")
        shown.setdefault(rev, when)
        last_seen = rev
    presented = [ms for ms in shown.values() if start <= ms <= stop]
    callbacks = [ms + offset for e in events if e["kind"] == "displayLink" for ms in e["ms"] if start <= ms + offset <= stop]
    raf = [interval for e in events if e["kind"] == "raf" for unix_ms, interval in e["samples"]
           if begin["unixMs"] <= unix_ms <= end["unixMs"]]
    sampled = {e["offer"]: e["colours"] for e in events if e["kind"] == "offer" and e.get("colours")}
    cold = []
    for event in events:
        if event["kind"] != "action":
            continue
        when = event["receivedMs"]
        if "colours" in event:
            # A same-view change (theme, speed) presents no new view name;
            # its first frame is the first shown frame whose colours differ
            # from the colours at input time.
            matches = [ms for rev, ms in shown.items() if ms >= when
                       and sampled.get(sent[rev]["offer"]) not in (None, event["colours"])]
        else:
            matches = [ms for rev, ms in shown.items() if ms >= when and sent[rev]["view"] == event["expected"]]
        cold.append({"view": event["expected"], "inputToFirstPresentationMs": min(matches) - when if matches else None})

    # The renderer's own timings and actual pipe lengths are observed at the
    # host. Read buffered events by their original timestamps.
    diagnostic = [e for file in directory.glob("daemon-*.jsonl") for batch in records(file)
                  for e in batch["events"] if start <= e["ms"] <= stop]
    turns = [e["detail"] for e in diagnostic if e["channel"] == "cc-candybar.renderer.turn"]
    draws = [e for e in turns if e["frames"]]
    wire = [e["detail"] for e in diagnostic if e["channel"] == "cc-candybar.renderer.write"]
    info = [e for e in events if e["kind"] == "resources"]
    first, last = info[0], info[-1]
    span_seconds = (last["receivedMs"] - first["receivedMs"]) / 1000
    remaining, = [e["pids"] for e in events if e["kind"] == "remainingWebKit"]
    initial = {p["pid"]: p for p in first["processes"]}
    usage = []
    for p in last["processes"]:
        before = initial.get(p["pid"])
        if not before:
            continue
        web = p["name"].startswith("com.apple.WebKit.")
        attribution = "lifetime-matched WebKit" if web and p["pid"] not in remaining else (
            "unconfirmed WebKit" if web else "system-wide" if p["name"] == "WindowServer" else "owned")
        role = "host" if p["pid"] == stats["after"]["pid"] else (
            "follower/recorder" if p["pid"] == begin["followerPid"] else
            "panel" if p["pid"] == begin["panelPid"] else
            "display sampler" if p["pid"] == begin.get("capturePid") else
            "renderer" if p["name"] == "node" else p["name"])
        usage.append({"role": role, "pid": p["pid"], "attribution": attribution,
                      "cpuMsPerSecond": (p["cpuMs"] - before["cpuMs"]) / span_seconds, "endRssKiB": p["rssKiB"]})
    # An offer can be coalesced before send, and a sent revision can be
    # superseded before capture. Sample motion only on the visible ones.
    colours = {sampled[sent[rev]["offer"]] for rev, ms in shown.items()
               if start <= ms <= stop and sent[rev]["offer"] in sampled}
    moving = begin["fixture"]["effect"] != "none"
    expected = round(seconds * display["maxHz"])
    host_samples = [b["ms"] for file in directory.glob("daemon-*.jsonl") for b in records(file)]
    errors = [e["reason"] for e in events if e["kind"] == "captureUnavailable"]
    if not host_samples or max(host_samples) < stop:
        errors.append("host timing samples stop before the measurement ends")
    if len(sent) != len(acknowledged) or set(sent) != set(acknowledged):
        errors.append("sent and acknowledged revisions disagree at teardown")
    if not shown or not callbacks or (moving and len(presented) < 2):
        errors.append("insufficient compositor or active refresh samples")
    # SCFrameStatus.complete and .idle cover a healthy stream. An idle
    # capture can retain the known warm-up revision throughout a still case.
    if (not timed_captures or any(e["status"] not in (0, 1) or
            (e["status"] == 0 and "revision" not in e) for e in timed_captures)
            or (sends and not presented)):
        errors.append("compositor did not observe the window throughout the timed interval")
    expected_view = "look" if begin["fixture"]["menu"] else "closed"
    if any(e["view"] != expected_view for e in offers):
        errors.append("the window changed view during measurement")
    if not raf:
        errors.append("no WebKit animation callback in the measured interval")
    if moving and len(colours) < 2:
        errors.append("the sampled bar colours did not change")
    if any(item["inputToFirstPresentationMs"] is None for item in cold):
        errors.append("cold action has no observed target frame")
    if not wire or not turns:
        # A completely still closed view may do no work over the interval.
        if offers or sends:
            errors.append("host transport timings or bytes missing during active frames")
    status = {}
    for e in timed_captures:
        k = str(e["status"])
        status[k] = status.get(k, 0) + 1
    matched = [p for p in usage if p["attribution"] == "lifetime-matched WebKit"]
    webkit_cpu = (sum(p["cpuMsPerSecond"] for p in matched)
                  if any(p["role"].startswith("com.apple.WebKit.WebContent") for p in matched) else None)
    return {
        "fixture": begin["fixture"], "errors": errors, "measuredSeconds": seconds,
        "displayMaxHz": display["maxHz"], "scale": display["scale"], "refreshCallbackMs": distribution(intervals(callbacks)),
        "webkitRafMs": distribution(raf),
        "targetRefreshSlots": expected, "displayLinkCallbacks": len(callbacks),
        "observedNewRevisions": len(presented), "observedPresentationIntervalsMs": distribution(intervals(presented)),
        "targetSlotsWithoutObservedNewRevision": max(0, expected - len(presented)) if moving and shown and callbacks else None,
        "captureStatuses": status, "coldActions": cold, "drawTurns": len(draws),
        "drawTurnMs": distribution([e["turnMs"] for e in draws if e["turnMs"] is not None]),
        "drawTurnMailboxMs": distribution([e["queuedMs"] for e in draws]),
        "drawTurnRoundTripOverheadMs": distribution([e["hopMs"] for e in draws if e["hopMs"] is not None]),
        "rendererMessages": len(wire), "rendererBytes": sum(e["bytes"] for e in wire),
        "windowOffers": len(offers), "hostToFollowerBytes": sum(e["bytes"] for e in offers),
        "panelFrames": len(sends), "panelBytes": sum(e["bytes"] for e in sends),
        "windowAcksInInterval": sum(e["kind"] == "presented" for e in during),
        "coalescedOverWholeCase": sum(e["kind"] == "offer" for e in events) - len(sent),
        "sendToDomAckMs": distribution([acknowledged[e["revision"]]["receivedMs"] - e["receivedMs"]
                                        for e in sends if e["revision"] in acknowledged]),
        "menuRows": sorted({e["rows"] for e in offers}), "colourSamplesDistinct": len(colours),
        "gpuBusyPercentSystemWide": distribution([e["gpu"] for e in info if e["gpu"] is not None]),
        "resourceIntervalSeconds": span_seconds, "processes": usage,
        "estimatedWebKitCpuMsPerSecond": webkit_cpu,
        "attributedCpuMsPerSecond": sum(p["cpuMsPerSecond"] for p in usage if p["role"] != "display sampler" and p["attribution"] == "owned"),
    }


def main(root):
    names = ["closed", "open", "wheel", "two", "four", "all"]
    results = {name: summarize(root / name) for name in names}
    for name, case in results.items():
        baseline = results["closed" if name == "closed" else "open"]
        case["incrementalCpuMsPerSecond"] = case["attributedCpuMsPerSecond"] - baseline["attributedCpuMsPerSecond"]
        webkit, control = case["estimatedWebKitCpuMsPerSecond"], baseline["estimatedWebKitCpuMsPerSecond"]
        case["estimatedIncrementalWebKitCpuMsPerSecond"] = webkit - control if webkit is not None and control is not None else None
        rate = case["observedNewRevisions"] / case["measuredSeconds"]
        case["incrementalCpuMsPerObservedRevision"] = case["incrementalCpuMsPerSecond"] / rate if rate and not case["errors"] else None
    report = {"cases": results, "revision": (root / "revision").read_text().strip()}
    (root / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    for name, case in results.items():
        print(f"{name:7} {case['windowOffers']:5} offers, {case['observedNewRevisions']:5} observed new revisions, "
              f"{case['incrementalCpuMsPerSecond']:7.1f} incremental CPU ms/s")
        for message in case["errors"]:
            print(f"        {message}")
    return 1 if any(case["errors"] for case in results.values()) else 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1])))

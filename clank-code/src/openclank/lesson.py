"""Opt-in learning state. Independent from course grades and ordinary chat."""
import json
import re
import time
from uuid import uuid4


def require(ok, message="Invalid learning response. Check the current step."):
    if not ok:
        raise ValueError(message)


def text(value, limit=2000, *, optional=False):
    require(isinstance(value, str) and len(value) <= limit and (optional or value.strip()),
            f"Expected text within {limit} characters.")
    return value


def plan(rows):
    require(isinstance(rows, list) and 0 < len(rows) <= 16, "Use 1 to 16 concepts.")
    nodes = {}
    for row in rows:
        require(isinstance(row, dict))
        key = text(row.get("id"), 40)
        require(re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]*", key) and key not in nodes,
                "Use distinct stable concept IDs.")
        deps = row.get("requires")
        require(isinstance(deps, list) and all(isinstance(i, str) for i in deps)
                and len(set(deps)) == len(deps), "Invalid prerequisites.")
        nodes[key] = dict(id=key, title=text(row.get("title"), 160), requires=deps)
    ordered = {}
    while len(ordered) < len(nodes):
        ready = {k: v for k, v in nodes.items() if k not in ordered and ordered.keys() >= set(v["requires"])}
        require(ready, "Check missing prerequisites or a cycle.")
        ordered.update(ready)
    return list(ordered.values())


def event(state, kind, content, **details):
    state["history"].append(dict(kind=kind, text=content, id=uuid4().hex,
                                 at=time.time_ns() // 1_000_000, node=state.get("node", ""),
                                 lesson=state.get("lesson"), **details))


def question(state, response, phase):
    prompt = text(response.get("question"), 900)
    options = response.get("choices", [])
    key = response.get("key", [])
    require(isinstance(options, list) and isinstance(key, list))
    if options:
        require(2 <= len(options) <= 6 and len(set(text(v, 220).casefold() for v in options)) == len(options))
        require(key and all(type(i) is int and 0 <= i < len(options) for i in key) and len(set(key)) == len(key))
    else:
        require(not key)
    state.update(phase=phase, question=prompt, choices=options, key=key)
    event(state, phase, prompt, choices=options)


def answer(data, options):
    abstain = data.get("abstain", False)
    require(type(abstain) is bool)
    confidence = data.get("confidence", "unsure")
    require(confidence in ("low", "unsure", "high"))
    reasoning = text(data.get("reasoning", ""), 800, optional=True)
    indices = data.get("selected", [])
    require(isinstance(indices, list) and all(type(i) is int and 0 <= i < len(options) for i in indices)
            and len(set(indices)) == len(indices))
    if abstain:
        return dict(text="Abstained", abstained=True, confidence=None, reasoning=reasoning)
    if options:
        require(indices, "Choose an answer or abstain.")
        value = " / ".join(options[i] for i in sorted(indices))
    else:
        value = text(data.get("answer"), 1500)
    return dict(text=value, abstained=False, confidence=confidence, reasoning=reasoning)


async def teach(s, data, ask):
    action = data.get("action")
    phase = s.get("phase")
    if action == "intensity":
        require(data.get("intensity") in ("gentle", "direct", "challenging"))
        s["intensity"] = data["intensity"]
        return
    if action == "correct":
        original = next((r for r in s["history"] if r["id"] == data.get("id") and
                         r["kind"] in ("answer", "attempt", "lesson", "resolve", "repair", "verdict")), None)
        require(original, "Choose an existing answer or explanation.")
        event(s, "correction", text(data.get("note")), correction=original["id"])
        s["history"][-1].update(node=original["node"], lesson=original["lesson"])
        return
    if action == "note":
        event(s, "reading note", text(data.get("note")))
        return
    require(not s.get("problem"), "Conclude practice before continuing the lesson.")
    if action == "start":
        s.update(goal=text(data.get("goal"), 480), material=text(data.get("material", ""), 1800, optional=True),
                 node="", lesson=uuid4().hex, plan=[], strands=[], phase="diagnose", probes=[])
        phase = "diagnose"
        event(s, "goal", s["goal"])
    context = dict(goal=s.get("goal"), intensity=s.get("intensity", "direct"))
    correction = next((r for r in reversed(s["history"]) if r["kind"] == "correction" and
                       r["lesson"] == s.get("lesson")), None)
    if correction:
        context["learnerCorrection"] = correction["text"][:400]
    if action in ("start", "skip", "answer") and phase == "diagnose":
        if action == "answer":
            a = answer(data, [])
            event(s, "answer", a["text"], **{k:v for k,v in a.items() if k != "text"})
            s["probes"].append(dict(question=s["question"], **a))
        # Leave room for the goal and authorized material in the CLI handoff.
        budget = len(json.dumps(s["probes"], ensure_ascii=False)) < 3000
        if budget and action != "skip" and not (action == "start" and data.get("skip") is True):
            result = await ask("diagnostic", "diagnose", **context, material=s["material"], probes=s["probes"])
            if "question" in result:
                question(s, {"question": result["question"]}, "diagnose")
                return
            strands = result.get("strands")
            require(isinstance(strands, list) and 1 <= len(strands) <= 10 and all(isinstance(r, dict) for r in strands))
            s["strands"] = [{k:text(r.get(k), 300) for k in ("strand","accepted","gap")} for r in strands]
        else:
            event(s, "diagnostic", "Skipped by learner" if budget else "Diagnostic context full")
            if not budget:
                s["strands"] = [dict(strand=s["goal"], accepted="Unconfirmed", gap="Recheck the boundary")]
        result = await ask("teacher", "plan", **context, material=s["material"], strands=s["strands"])
        s.update(phase="plan", plan=plan(result.get("plan")))
        return
    if action == "revise" and phase == "plan":
        result = await ask("teacher", "revise", **context, plan=s["plan"], revision=text(data.get("revisionText"), 800))
        revised = plan(result.get("plan"))
        original = {r["title"]:r["id"] for r in s["plan"]}
        require(all(original.get(r["title"], r["id"]) == r["id"] for r in revised), "Keep unchanged concept IDs.")
        s.update(plan=revised)
        return
    if action == "begin" and phase in ("plan", "next"):
        done = {e["node"] for e in s["history"] if e["lesson"] == s["lesson"] and e["kind"] == "passed"}
        node = next((r for r in s["plan"] if r["id"] == data.get("node")), None)
        require(node and done >= set(node["requires"]), "Check prerequisites first.")
        s["node"] = node["id"]
        result = await ask("teacher", "predict", **context, node=node, strands=s["strands"], material=s["material"])
        event(s, "lesson", text(result.get("text")))
        question(s, result, "predict")
        return
    require(action == "answer" and phase in ("predict", "check"))
    a = answer(data, s["choices"])
    context.update(node=next(r for r in s["plan"] if r["id"] == s["node"]), question=s["question"],
                   choices=s["choices"], key=s["key"], answer=a)
    correct = None
    if not a["abstained"] and s["choices"]:
        correct = set(s["key"]) == set(data["selected"])
    feedback = ""
    if phase == "check" and correct is None and not a["abstained"]:
        result = await ask("teacher", "grade", **context)
        correct = result.get("correct")
        require(type(correct) is bool)
        feedback = text(result.get("text"))
    signal = ("abstention" if a["abstained"] else "shaky success" if correct and a["confidence"] == "low"
              else "confident miss" if correct is False and a["confidence"] == "high" else "response")
    event(s, "answer", a["text"], correct=correct, signal=signal, **{k:v for k,v in a.items() if k != "text"})
    if phase == "check" and correct and signal != "shaky success":
        event(s, "passed", feedback or "Exact match.")
        s.update(phase="next")
        return
    mode = "resolve" if phase == "predict" else "repair"
    result = await ask("teacher", mode, **context, correct=correct, signal=signal, assessment=feedback[:500])
    require(result.get("question") != s["question"], "Try a fresh example.")
    event(s, mode, text(result.get("text")))
    question(s, result, "check")


def visible(s):
    from .lesson_cards import deck_view
    result = {k:v for k,v in s.items() if k not in ("account","workspace","key","probes","material","problem","results","cards")}
    if s.get("problem"):
        result["problem"] = {k:v for k,v in s["problem"].items() if k != "reference"}
    result["results"] = s.get("results", [])  # Explicit conclusion unlocks the worked solution.
    return {**result, **deck_view(s)}


async def apply(s, data, ask):
    from .lesson_cards import cards
    from .lesson_practice import practice
    action = text(data.get("action"), 32)
    drawing = None
    if action in ("answer","submit","note") and data.get("drawing") is not None:
        from .answer_media import validate_drawing
        drawing = validate_drawing(data["drawing"])
    if action.startswith("card"):
        cards(s, data)
    elif action in ("practice","coding","submit","stuck","conclude","pauseProblem","retest"):
        await practice(s, data, ask)
    else:
        await teach(s, data, ask)
    if drawing:
        row = next(e for e in reversed(s["history"]) if e["kind"] in ("answer","attempt","reading note"))
        row["drawing"] = drawing
    s["revision"] += 1

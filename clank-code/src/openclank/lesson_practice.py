"""Coaching only. No course repository writes and no implicit code execution."""
from uuid import uuid4
from .lesson import answer, event, require, text

RUNGS = ("R0 redirect", "R1 reframe", "R2 family", "R3 rule", "R4 outline", "R5 worked step")
MISSES = ("cue", "discrimination", "execution", "careless", "structural")


def weakest(s, target):
    nodes = {n["id"]: n for n in s.get("plan", [])}
    require(isinstance(target, str) and target in nodes)
    eligible = set()
    pending = [target]
    while pending:
        key = pending.pop()
        if key in eligible:
            continue
        require(key in nodes, "Unknown prerequisite.")
        eligible.add(key)
        pending.extend(nodes[key]["requires"])

    def priority(key):
        attempts = [e for e in s["history"] if e["lesson"] == s["lesson"] and
                    e["node"] == key and e["kind"] in ("answer", "attempt") and e.get("correct") is not None]
        score = sum(1 if e["correct"] and not e.get("help") and e.get("confidence") != "low" else -1
                    for e in attempts[-3:])
        return score, attempts[-1]["at"] if attempts else 0, -sum(key in r["requires"] for r in nodes.values()), key
    return nodes[min(eligible, key=priority)]


def practice_event(s, problem, kind, value, **details):
    event(s, kind, value, problem=problem["id"], help=problem.get("help"), **details)
    s["history"][-1]["node"] = problem["target"]


async def practice(s, data, ask):
    action = data.get("action")
    p = s.get("problem")
    if action in ("practice", "coding", "retest"):
        require(not p, "Conclude the current problem first.")
        if action == "retest":
            source = next((r for r in s.get("results", []) if r["id"] == data.get("id") and r["retest"] == "scheduled"), None)
            require(source, "Retest no longer pending.")
            role, target, topic = source["role"], source["target"], source["topic"]
        elif data.get("node"):
            n = weakest(s, data["node"])
            role, target, topic = action, n["id"], n["title"]
        else:
            role, topic = action, text(data.get("topic"), 1200)
            target = text(data.get("target") or topic[:160], 200)
        prior = s.setdefault("results", [])
        recent = [r["question"] for r in prior[-3:]]
        if action == "retest" and source["question"] not in recent:
            recent.append(source["question"])
        difficulty = "harder" if prior and prior[-1]["outcome"] == "independent" else "foundational"
        mode = ("recall", "discrimination", "composition")[len(prior) % 3]
        result = await ask(role, "problem", topic=topic, mode=mode, difficulty=difficulty, avoid=recent)
        question = text(result.get("question"), 800)
        require(question.strip().casefold() not in {v.strip().casefold() for v in recent}, "Use a fresh problem.")
        problem = dict(id=uuid4().hex, role=role, target=target, topic=topic, question=question,
                       mode=mode, difficulty=difficulty, paused=False, attempts=0, rung=-1,
                       retestOf=data["id"] if action == "retest" else None)
        if role == "coding":
            for k in ("starter", "tests", "reference"):
                problem[k] = text(result.get(k), 1100)
        s["problem"] = problem
        practice_event(s, problem, "problem", question)
        return
    require(p, "No open problem.")
    if action == "pauseProblem":
        p["paused"] = not p["paused"]
        return
    require(not p["paused"], "Resume this problem first.")
    if action == "conclude":
        outcome = data.get("outcome")
        require(outcome in ("solved", "moved on", "surrendered"))
        if outcome == "solved":
            require(p.get("correct") is True, "A positive verdict is required.")
            outcome = "assisted" if p.get("help") else "independent"
        if p["retestOf"] and p["attempts"]:
            next(r for r in s["results"] if r["id"] == p["retestOf"])["retest"] = "completed"
        p["outcome"] = outcome
        p["retest"] = "scheduled" if data.get("retest") is True else "dismissed"
        s["results"].append(p)
        practice_event(s, p, "conclusion", outcome)
        if p["role"] == "coding":
            practice_event(s, p, "reference", p["reference"])
        s.pop("problem")
        return
    context = {k:v for k,v in p.items() if k in ("question", "starter", "tests", "help")}
    if action == "stuck":
        if p.get("correct"):
            raise ValueError("Conclude the solved problem before requesting more help.")
        p["rung"] = min(5, p["rung"] + 1)
        p["help"] = RUNGS[p["rung"]]
        context.update(help=p["help"], difficulty=text(data.get("difficulty", ""), 400, optional=True))
        if p["role"] != "coding":
            context["previous"] = p.get("feedback")
        response = await ask(p["role"], "stuck", **context)
        practice_event(s, p, "hint", text(response.get("text")))
        return
    require(action == "submit")
    if p["role"] == "coding":
        a = dict(text=text(data.get("answer"), 12000), reasoning=text(data.get("reasoning", ""), 800, optional=True),
                 observations=text(data.get("observations", ""), 1200, optional=True))
        # No executable grant in the teaching dock. Keep exact code, including indentation.
        require(data.get("verdict") in ("pass", "fail"), "Choose a manual test verdict.")
        correct = data["verdict"] == "pass"
        miss = data.get("miss") if not correct else None
        feedback = text(data.get("feedback"), 800)
        a["manual"] = True
    else:
        a = answer(data, [])
        require(not a["abstained"], "Use Stuck for help, or conclude to move on.")
        result = await ask("practice", "assess", **context, answer=a)
        correct = result.get("correct")
        require(type(correct) is bool)
        miss = result.get("miss") if not correct else None
        feedback = text(result.get("text"), 1000)
    require(correct or miss in MISSES, "Classify the first missed move.")
    if miss:
        p["miss"] = miss
    p.update(correct=correct, feedback=feedback, attempts=p["attempts"] + 1)
    practice_event(s, p, "attempt", a.pop("text"), correct=correct, miss=miss, **a)
    practice_event(s, p, "manual verdict" if a.get("manual") else "verdict", feedback)

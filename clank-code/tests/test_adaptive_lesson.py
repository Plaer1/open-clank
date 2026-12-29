"""Explicit learning only, scoped saved chat, no live provider or code execution."""
import asyncio
import copy
import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import APIRouter, FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from core import database
from routes import vibe_check_routes
from src.openclank import agent_session_gateway, lesson, learning_roles, learning_runtime, vibe_check

PLAN = [dict(id="apply", title="Apply", requires=["base"]), dict(id="base", title="Base", requires=[])]
SCOPE = dict(chat="chat", owner="alice", account="account", workspace="w")


def test_plan_rejects_cycles_and_missing_endpoints():
    assert lesson.plan(PLAN) == PLAN[::-1]
    for bad in (PLAN[:1], PLAN + PLAN, [PLAN[0], dict(PLAN[1], requires=["apply"])]):
        with pytest.raises(ValueError):
            lesson.plan(bad)


@pytest.mark.asyncio
async def test_scoped_diagnosis_replay_and_resume(tmp_path, monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    database.Session.__table__.create(engine)
    sessions = sessionmaker(engine)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    with sessions() as db:
        db.add(database.Session(id="chat", name="A", owner="alice", workspace_id="w",
                                endpoint_url="https://example.test", model="test"))
        db.commit()
    scope = learning_runtime.WorkerScope("account", "w", "chat", 0)
    monkeypatch.setattr(agent_session_gateway, "learning_worker_context", lambda *a, **k:(scope, lambda:True))
    runtime = learning_runtime.LearningRuntime(tmp_path / "ledger.db")
    monkeypatch.setattr(learning_runtime, "worker_runtime", lambda:runtime)
    monkeypatch.setattr(vibe_check_routes, "_load_for_user", lambda u:{})
    calls = []
    async def complete(role, **params):
        step = json.loads(params["messages"][0]["content"])["step"]
        calls.append((role,step))
        await asyncio.sleep(0)
        return json.dumps({
            "diagnose":{"strands":[dict(strand="numbers", accepted="one", gap="two")]},
            "plan":{"plan":PLAN}, "predict":{"question":"One more?", "text":"Start from one."},
            "resolve":{"text":"Add one.","question":"Select even numbers","choices":["2","3","4"],"key":[0,2]},
            "repair":{"text":"Pairs","question":"Count pairs"},
            "grade":{"correct":True,"text":"Good."},
        }[step])
    monkeypatch.setattr(learning_roles, "complete_role", complete)
    app, router = FastAPI(), APIRouter()
    vibe_check_routes.install(router,lambda *args:"alice",SimpleNamespace(sessions={}))
    app.include_router(router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://example.test",
                                 headers={"X-Copal-Account":"account"}) as client:
        path = "/api/session/chat/lesson"
        assert (await client.get(path)).json()["history"] == [] and not calls
        start = dict(action="start",goal="Count",revision=0)
        a,b = await asyncio.gather(client.patch(path,json=start),client.patch(path,json=start))
        assert sorted([a.status_code,b.status_code]) == [200,409], (a.text,b.text)
        assert calls == [("diagnostic","diagnose"),("teacher","plan")]
        assert runtime.steps(scope, current=lambda:True, role="teacher")[0]["delivered"]
        async def send(revision, action, **kw):
            response = await client.patch(path,json=dict(action=action,revision=revision,**kw))
            assert response.status_code == 200, response.text
            return response.json()
        await send(1,"begin",node="base")
        s = await send(2,"answer",abstain=True)
        assert "key" not in s and s["history"][-3]["abstained"]
        s = await send(3,"answer",selected=[2,0],confidence="low",reasoning="I guessed")
        assert s["phase"] == "check" and s["history"][-3]["signal"] == "shaky success"
        assert vibe_check.learning_snapshot(**SCOPE)["plan"] == PLAN[::-1]
        assert any(e.get("reasoning") == "I guessed" for e in vibe_check.observations(**SCOPE))
        assert (await client.get(path)).json() == s
        assert (await send(4,"answer",answer="two",confidence="high"))["phase"] == "next"
        await send(5,"correct",id=s["history"][-3]["id"],note="Actually counted pairs")
        assert vibe_check.observations(**SCOPE)[-1]["correction"] == s["history"][-3]["id"]
        correction, = vibe_check.learning_snapshot(**SCOPE)["corrections"]
        assert correction["text"] == "Actually counted pairs" and correction["target"] == s["history"][-3]["id"]
        await send(6,"start",goal="Other",skip=True)
        assert calls.count(("diagnostic","diagnose")) == 1
        with pytest.raises(vibe_check.ReviewConflict):
            vibe_check.learning_state(**{**SCOPE,"workspace":"other"})


@pytest.mark.asyncio
async def test_manual_code_retries_hints_and_retest():
    state = dict(history=[],revision=0)
    async def ask(role, step, **kwargs):
        if step == "stuck":
            return dict(text="Try the boundary")
        return dict(question="New" if kwargs["avoid"] else "First",starter="x",tests="assert x",reference="private")
    async def send(action,**kw):
        await lesson.apply(state,dict(action=action,**kw),ask)
    await send("coding",topic="edge cases")
    assert "private" not in json.dumps(lesson.visible(state))
    for _ in range(7):
        await send("stuck")
    for verdict in ("fail","pass"):
        await send("submit",answer="  x\n",reasoning="my reason",observations="no runtime",feedback="boundary",
                   verdict=verdict,miss="execution")
    assert [e["text"] for e in state["history"] if e["kind"] == "attempt"] == ["  x\n"]*2
    await send("conclude",outcome="solved",retest=True)
    r = state["results"][0]
    assert r["help"].startswith("R5") and r["outcome"] == "assisted"
    await send("retest",id=r["id"])
    assert r["retest"] == "scheduled"
    await send("submit",answer="code",feedback="denied execution, reviewed manually",verdict="pass")
    await send("conclude",outcome="solved")
    assert r["retest"] == "completed" and "grade" not in state


def test_fsrs_overlap_restart_and_zone():
    from src.openclank.lesson_cards import cards, DEFAULT
    s = {}
    for name in ("A","B"):
        cards(s,dict(action="cardAdd",deck=name,front="Cue",back="Answer"))
    c, = s["cards"]
    assert c["decks"] == ["A","B"]
    cards(s,dict(action="cardRate",id=c["id"],rating=4))
    schedule = copy.deepcopy(c["schedule"])
    s = json.loads(json.dumps(s))
    cards(s,dict(action="cardSettings",**{**DEFAULT,"zone":"Asia/Tokyo"}))
    cards(s,dict(action="cardRate",id=c["id"],rating=0))
    cards(s,dict(action="cardEdit",id=c["id"],front="Changed",back="A",deck="A"))
    assert s["cards"][0]["schedule"] == schedule
    assert lesson.visible(s)["cards"][0]["extra"] == 1


@pytest.mark.asyncio
async def test_practice_prioritizes_a_gap_and_requires_explicit_conclusion():
    state = dict(history=[], revision=0, plan=lesson.plan(PLAN), lesson="lesson")
    async def ask(role, step, **data):
        assert role == "practice"
        if step == "problem":
            assert data["topic"] == "Base" and data["mode"] == "recall"
            return dict(question="Recall the premise")
        return dict(correct=False, miss="structural", text="Check the premise")
    await lesson.apply(state,dict(action="practice",node="apply"),ask)
    await lesson.apply(state,dict(action="submit",answer="converse",reasoning="Maybe reversed"),ask)
    assert state["problem"]["miss"] == "structural"
    with pytest.raises(ValueError):
        await lesson.apply(state,dict(action="conclude",outcome="solved"),ask)
    await lesson.apply(state,dict(action="conclude",outcome="surrendered"),ask)
    assert state["results"][0]["retest"] == "dismissed"


@pytest.mark.asyncio
async def test_confident_partial_set_requires_repair():
    state = dict(history=[], revision=0, plan=lesson.plan(PLAN), node="base", phase="check",
                 question="Choose two", choices=["a","b","c"], key=[0,2])
    async def ask(role, step, **data):
        assert step == "repair" and data["signal"] == "confident miss"
        return dict(text="Check both terms", question="Try a new pair")
    await lesson.apply(state,dict(action="answer",selected=[0],confidence="high"),ask)
    assert state["phase"] == "check" and state["history"][0]["correct"] is False


def test_weakest_reaches_transitive_prerequisites_in_unordered_snapshot():
    from src.openclank.lesson_practice import weakest
    chain = [dict(id="goal", title="Goal", requires=["apply"]), *PLAN,
             dict(id="unrelated", title="Unrelated", requires=[])]
    misses = [dict(lesson="topic", node=n, kind="attempt", correct=False, at=i)
              for i, n in enumerate(["unrelated", "base"])]
    state = dict(lesson="topic", history=misses, plan=chain)
    assert weakest(state, "goal")["id"] == "base"

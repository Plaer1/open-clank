from src.openclank.learning_context import project_snapshot


def test_lesson_rebuild_uses_current_plan_and_acknowledged_corrections():
    lesson = dict(version=1, plan=[dict(id="b", requires=["a"])], problem={"prompt":"try again"},
                  cursor=2, help="R2", evidence=["e1"], next="submit")
    row = dict(id="d1", target="a", speaker="user", correction="original:user", delivered=True, text="new evidence")
    side = dict(version=1, cursor=3, acknowledged=2,
                observations=[row, {**row, "delivered":False, "text":"not delivered"}])
    message = project_snapshot(lesson, side)
    assert message["role"] == "user"
    assert all(s in message["content"] for s in ['"requires":["a"]', 'try again', '"corrects":"original:user"',
                                                '"delivered":2', 'R2', '"next":"submit"'])
    assert "new evidence" not in message["content"] and "not delivered" not in message["content"]
    assert project_snapshot({**lesson, "version":2}, side) is None
    assert project_snapshot({**lesson, "problem":{"prompt":"a"*30000}}, side) is None


def test_background_cut_settles_before_next_turn_and_rejects_stale_state(monkeypatch):
    import asyncio
    from core import models
    from src import context_compactor as cc

    async def run():
        started, release = asyncio.Event(), asyncio.Event()
        async def summary(**kwargs):
            started.set()
            await release.wait()
            return "confirmed plan"

        monkeypatch.setattr(cc, "_complete_text", summary)
        monkeypatch.setattr(cc, "get_context_length", lambda *args: 20)
        monkeypatch.setattr(cc, "estimate_tokens", lambda msgs: 100)
        monkeypatch.setattr(cc, "session_has_persistent_engine", lambda s: False)
        monkeypatch.setattr(models, "get_session_manager_instance", lambda: None)
        for changed in (True, False):
            started.clear()
            release.clear()
            rows = [models.ChatMessage(role,str(i)) for i,role in enumerate(
                ["user","assistant","user","assistant","tool","tool","user","assistant"])]
            session = models.Session("chat","test","fixture","m",history=list(rows),owner="owner")
            cc.start_idle_compaction(session, "owner")
            await asyncio.wait_for(started.wait(), 2)
            waiter = asyncio.create_task(cc.settle_idle_compaction(session))
            await asyncio.sleep(0)
            assert not waiter.done() and session.history == rows
            if changed:
                session.model = "other"
            release.set()
            await waiter
            if changed:
                assert session.history == rows
            else:
                assert session.history[0].metadata["projection_version"] == 1
                assert session.history[1:] == rows[2:]

    asyncio.run(run())


def test_snapshot_after_lesson_correction_excludes_private_answer_and_prior_lesson(monkeypatch):
    from src.openclank import vibe_check

    current = dict(kind="correction", id="revision", correction="attempt", text="Actually counted pairs", lesson="x")
    state = dict(revision=3, lesson="x", plan=[], problem=dict(question="a", reference="private", help="R2"),
                 history=[current, {**current, "lesson":"y", "id":"before", "text":"previous correction"}])
    monkeypatch.setattr(vibe_check, "learning_state", lambda **scope: state)
    message = project_snapshot(vibe_check.learning_snapshot(), dict(version=1, cursor=0, acknowledged=0, observations=[]))
    content = message["content"]
    assert "Actually counted pairs" in content and '"target":"attempt"' in content
    assert "private" not in content and "previous correction" not in content


def test_side_correction_has_one_body_across_admission_cut_and_reopen(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from core.models import ChatMessage, Session
    from routes import side_chat_routes
    from src.openclank import agent_session_gateway, learning_context, learning_runtime, side_chat, vibe_check

    session = Session("chat", "fixture", "", "model", owner="owner",
                      history=[ChatMessage("assistant", "passage", persistence_id="m")])
    path = tmp_path / "steps.sqlite"
    runtime = learning_runtime.LearningRuntime(path)
    monkeypatch.setattr(learning_runtime, "_runtime", runtime)
    scope = side_chat.scope_for(session, "account")
    def authority(*args, **kwargs):
        return scope, lambda: True

    monkeypatch.setattr(side_chat_routes, "learning_worker_context", authority)
    monkeypatch.setattr(agent_session_gateway, "learning_worker_context", authority)
    monkeypatch.setattr(vibe_check, "learning_state", lambda **kw: dict(history=[], revision=1, plan=[{"id":"step"}]))
    request = SimpleNamespace(state=SimpleNamespace(authenticated=True), method="POST",
                              app=SimpleNamespace(state=SimpleNamespace(
                                  auth_manager=SimpleNamespace(account_id=lambda owner: "account"))))
    anchor = side_chat.anchor_for(session, "m", "passage")

    async def submit(text, previous=None):
        async def produce(payload):
            yield {"result":"help"}
        async for row in runtime.stream(scope, run_id="side:one", request_id="followup" if previous else "init", role="side_chat",
                payload=dict(anchor=anchor, text=text, correction=previous and previous + ":user"),
                previous_delivery_id=previous, interactive=True, current=lambda: True,
                produce=produce, validate=lambda result: True):
            assert row["status"] == "waiting"
            return row["delivery_id"]

    def admission():
        changes = side_chat.foreground_updates(request, session, "owner")
        changes.append(learning_context.foreground_snapshot(request, session, "owner"))
        return " ".join(row["content"] for row in changes)

    async def run():
        original = await submit("original")
        assert admission().count("original") == 1
        session.history.insert(0, ChatMessage("system", "summary", metadata={"compacted":True}))
        corrected = await submit("J41Sample", original)
        first = admission()
        assert first.count("J41Sample") == 1 and "original" not in first
        assert "J41Sample" not in admission()
        monkeypatch.setattr(learning_runtime, "_runtime", learning_runtime.LearningRuntime(path))
        restored = admission()
        assert "J41Sample" not in restored and '"delivered":2' in restored
        assert corrected + ":user" in restored and original + ":user" in restored and '"id":"step"' in restored

    asyncio.run(run())

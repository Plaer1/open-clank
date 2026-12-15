from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from core.database import ScheduledTask, Session, TaskRun
from src.openclank import native_chat_cron as cron
from src.openclank.account_request_barrier import AccountRequestBarrier

@pytest.fixture
def fixture(tmp_path, monkeypatch):
    engine = create_engine("sqlite:///" + str(tmp_path / "timer.sqlite"))
    for table in (Session.__table__, ScheduledTask.__table__, TaskRun.__table__):
        table.create(engine)
    with engine.begin() as con:
        con.exec_driver_sql("ALTER TABLE scheduled_tasks ADD COLUMN creation_witness_json TEXT")
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(cron, "SessionLocal", sessions)
    monkeypatch.setattr("src.settings.get_setting", lambda *args: [])
    monkeypatch.setattr("src.tool_security.blocked_tools_for_owner", lambda owner: set())
    auth = SimpleNamespace(account_id=lambda name: "owner-id" if name == "owner" else name,
        username_for_account_id=lambda account: "owner" if account == "owner-id" else account,
        get_privileges=lambda owner: {"can_use_agent": True}, is_account_lifecycle_fenced=lambda owner: False)
    with sessions() as db:
        db.add(Session(id="host-chat", owner="owner", name="My chat", provider_model_route_id="route",
                       endpoint_url="", model="model", workspace_id="workspace", archived=False))
        db.commit()
    state = SimpleNamespace(auth_manager=auth, account_request_barrier=AccountRequestBarrier(lambda owner: False))
    ceiling = {"version": 1, "blockAllToolCalls": False, "disabledTools": ["bash"], "hiddenTools": [], "allowedTools": None}
    binding = cron.NativeCronBinding(state=state, owner="owner", account="owner-id", chat="host-chat",
                                     workspace="workspace", route="route", choices={"noMemory": True}, ceiling=ceiling)
    def call(action, key, **params):
        return binding.operate({"operation": {"action": action, **params}}, {"sessionID": "engine-chat"}, key, lambda: True)
    return call, sessions, state, ceiling


def test_schedule_controls_and_revocation(fixture):
    call, sessions, state, _ = fixture
    with pytest.raises(ValueError, match="destination"):
        call("schedule", "foreign", session_id="other-chat", cron="* * * * *", prompt="other")
    one = call("schedule", "first", cron="0 13 * * *", prompt="check", durable=True)
    job = one.split()[1]
    assert job in call("list", "list", durable_only=True)
    assert "check" in call("get", "details", id=job)
    assert call("rename", "change", id=job, prompt="second") == "Job updated."
    assert "second" in call("get", "details", id=job)
    assert call("delete", "cancel", id=job) == "Job cancelled."
    assert call("list", "empty") == "No scheduled jobs."
    first = call("loop", "a", delay_seconds=1, prompt="repeat").split()[1]
    second = call("loop", "b", delay_seconds=3600, prompt="repeat").split()[1]
    assert first != second and first not in call("list", "loop-list") and second in call("list", "loop-list")
    with pytest.raises(ValueError, match="destination"):
        state.auth_manager.account_id = lambda owner: "new-account"
        call("get", "revoked", id=second)


@pytest.mark.asyncio
async def test_fire_reauthorizes_original_chat_once(fixture, monkeypatch):
    call, sessions, state, ceiling = fixture
    job = call("schedule", "first", cron="* * * * *", one_shot=True, prompt="say hello", durable=True).split()[1]
    with sessions() as db:
        task = db.get(ScheduledTask, job)
        task.next_run = cron._now() - timedelta(seconds=1)
        db.add(TaskRun(id="run", task_id=job, status="running"))
        db.commit()
    seen = []
    app = SimpleNamespace(state=state)
    async def handler(req):
        guard = req.state.native_cron_occurrence
        body = await req.json()
        assert guard.current() and guard.permits(ceiling)
        assert not guard.permits({**ceiling, "disabledTools": []})
        assert body["session"] == "host-chat" and body["message"].endswith("say hello")
        assert not getattr(req.state, "authenticated", False)
        seen.append(guard.marker)
        async def frames():
            yield "data: [DONE]\n\n"
        return SimpleNamespace(body_iterator=frames())
    state.openclank_chat_stream_handler = handler
    monkeypatch.setattr("src.agent_runs.is_active", lambda chat: False)
    monkeypatch.setattr("src.agent_runs.get_run", lambda chat: SimpleNamespace(status="done", client_turn_id=seen[-1]))
    assert "originating chat" in await cron.fire(app, task, "run")
    with pytest.raises((ValueError, RuntimeError, LookupError)):
        await cron.fire(app, task, "run")
    assert len(seen) == 1

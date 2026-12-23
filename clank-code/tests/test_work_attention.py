from types import SimpleNamespace

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from routes.orchestration_routes import setup_orchestration_routes
from src.openclank.work_attention import live_requests, plan_review


def test_only_live_owner_chat_requests_and_exact_plan_review():
    def request(request_id, *, owner="alice", chat="chat", done=False, blocking=True):
        return SimpleNamespace(request_id=request_id, owner=owner, odysseus_session_id=chat, turn_id="turn",
                               blocking=blocking, _future=SimpleNamespace(done=lambda: done))

    handler = SimpleNamespace(pending_requests={row.request_id: row for row in (
        request("question"), request("answered", done=True), request("different", chat="elsewhere"),
        request("foreign", owner="bob"), request("optional", blocking=False),
    )})
    supervisor = SimpleNamespace(question_handler_for=lambda owner: handler)
    assert live_requests([supervisor], "alice", "chat") == (
        [{"kind": "question", "id": "question", "turn": "turn"}], "available",
    )
    assert live_requests([None], "alice", "chat") == ([], "unavailable")

    plan = {"status": "draft", "revision": 2, "digest": "a" * 64, "plan": "private text"}
    assert plan_review({"plan_state": plan}) == {"kind": "plan_review", "id": "2"}
    assert plan_review({"plan_state": {**plan, "status": "approved"}}) is None
    assert plan_review({"plan_state": {**plan, "plan_files_pending": True}}) is None


def test_current_chat_attention_route_rechecks_live_source(monkeypatch):
    from src.openclank import transcript_projection

    state = {"rows": [{"kind": "approval", "id": "approval-current", "turn": "turn"}]}
    app = FastAPI()
    app.state.auth_manager = SimpleNamespace(account_id=lambda owner: "account" if owner == "alice" else None,
                                             username_for_account_id=lambda account: "alice")
    app.state.mimo_supervisor = SimpleNamespace(work_attention_requests=lambda owner, chat: state["rows"])
    monkeypatch.setattr(transcript_projection, "get_mimo_state", lambda *_args, **_kwargs: {})

    def verify(_request, chat, _manager):
        if chat != "owned":
            raise HTTPException(404)
        return "alice"

    app.include_router(setup_orchestration_routes(None, owner_verifier=verify))
    client = TestClient(app)
    endpoint = "/api/orchestration/owned/work-attention"
    assert client.get(endpoint).json()["items"] == state["rows"]
    state["rows"] = []
    assert client.get(endpoint).json() == {"scope": "current_chat", "coverage": "available", "items": []}
    assert client.get("/api/orchestration/other/work-attention").status_code == 404


def test_scheduler_page_requires_the_receipted_live_wait(tmp_path):
    import json

    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import Session

    from core.database import Base, ScheduledTask, TaskRun, TaskWaitRequest
    from src.openclank.task_observations import scheduler_observations

    engine = create_engine(f"sqlite:///{tmp_path / 'attention.db'}")
    Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.exec_driver_sql("ALTER TABLE task_runs ADD COLUMN execution_context_json TEXT")
    binding = {"request_id": "callback"}
    with Session(engine) as session:
        session.add(ScheduledTask(id="task", name="Routine", owner="alice", host_account_id="account", workspace_id="space"))
        session.add(TaskRun(id="run", task_id="task", status="issued_waiting"))
        session.add(TaskWaitRequest(id="wait", task_id="task", run_id="run", session_id="original", owner="alice",
                                    workspace_id="space", kind="question", state="waiting",
                                    payload=json.dumps({"_openclank_native_wait": binding, "secret": "private"})))
        session.flush()
        witness = {"version": 1, "account_id": "account", "workspace_id": "space", "task_id": "task",
                   "run_id": "run", "taskspec_sha256": "a" * 64}
        session.execute(text("UPDATE task_runs SET execution_context_json=:witness WHERE id='run'"),
                        {"witness": json.dumps(witness, sort_keys=True, separators=(",", ":"))})
        session.commit()
        options = {"owner": "alice", "source": "scheduler_wait", "limit": 1, "workspace_id": "space",
                   "account_id": "account", "policy_generation": 1}

        def live_wait(**arguments):
            assert arguments == {"owner": "alice", "session_id": "original", "account_id": "account",
                                 "request_id": "callback", "kind": "question", "root_operation_id": "turn-task-run:run"}
            return binding, None, None

        rows = lambda callback: scheduler_observations(session, **options, live_wait=callback)["sources"]["scheduler_wait"]["items"]
        assert rows(live_wait)[0]["attention"] == {"kind": "question", "sessionId": "original"}
        assert "private" not in repr(rows(live_wait))
        assert "attention" not in rows(lambda **_kwargs: None)[0]
        assert session.get(TaskWaitRequest, "wait").state == "waiting"

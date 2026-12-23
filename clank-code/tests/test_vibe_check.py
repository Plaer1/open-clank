"""Review state through the actual chat-row storage and control helpers."""
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from core import database
from src.openclank import treehouse_tutor, vibe_check

PREFS = {"vibe_check_suggest": True}
RECORD = """What happens if the receipt never arrives?

### Review record
Q1 | Decide retry identity.
D1 | settled |  | Keep the same identifier.
D2 | settled | D1 | Return the previous result.
Fact | No proof of server restart behavior.
Assumption | Receipts expire after a day.
Fact | password=keep-this-out"""

@pytest.fixture
def scope(monkeypatch):
    engine = create_engine("sqlite:///:memory:")
    database.Session.__table__.create(engine)
    db_factory = sessionmaker(engine)
    monkeypatch.setattr(database, "SessionLocal", db_factory)
    with db_factory() as db:
        db.add_all((
            database.Session(id="chat", owner="alice", name="Chat", workspace_id="workspace", endpoint_url="https://example.test", model="test-model", mimo_state={
                "plan_state": {"status": "draft", "revision": 3, "plan": "Handle retries after receipt loss"},
                "unrelated": {"preserved": True},
            }),
            database.Session(id="other", owner="alice", name="Other", workspace_id="workspace", endpoint_url="https://example.test", model="test-model"),
            database.Session(id="bob-chat", owner="bob", name="Bob", workspace_id="workspace", endpoint_url="https://example.test", model="test-model"),
        ))
        db.commit()
    return dict(chat="chat", owner="alice", account="subject", prefs=PREFS, current=lambda: True)


def prepare(scope, root, text, **changes):
    return vibe_check.prepare(workspace="workspace", root=root, text=text, **{**scope, **changes})


def complete(scope, turn, text=RECORD):
    vibe_check.complete(turn, workspace="workspace", text=text, **scope)


def control(scope, action, revision):
    return vibe_check.controls(action=action, revision=revision, **scope)


@pytest.mark.parametrize("saved", [{}, {"vibe_check_enabled": False}])
def test_review_lifecycle(scope, saved):
    scope["prefs"] = saved
    assert prepare(scope, "ordinary", "grill me on my plan") is None
    start = prepare(scope, "first", "/vibe-check")
    assert start.active and "receipt loss" in start.prompt
    assert start.snapshot["intensity"] == "roast"
    complete(scope, start)
    complete(scope, start, "Wrong duplicate result")
    state = vibe_check.controls(**scope)
    assert state["revision"] == 2 and state["has_questions"]
    assert not vibe_check.controls(**{**scope, "chat": "other"}).get("status")
    assert not vibe_check.controls(**{**scope, "account": "different"}).get("status")
    assert not vibe_check.controls(**{**scope, "owner": "bob", "chat": "bob-chat"}).get("status")
    with pytest.raises(vibe_check.ReviewConflict, match="already"):
        prepare(scope, "first", "yes")
    with pytest.raises(vibe_check.ReviewConflict, match="changed"):
        prepare(scope, "stale", "yes", expected=1)
    quieter = prepare(scope, "quiet", "no jokes", expected=2)
    assert quieter.snapshot["intensity"] == "roast"
    assert quieter.snapshot["humor"] is False
    assert "keep-this-out" not in quieter.prompt
    assert quieter.snapshot["decisions"]["D2"]["depends_on"] == ["D1"]
    paused = control(scope, "pause", 3)
    complete(scope, quieter, "Old terminal")
    assert prepare(scope, "ordinary", "Ordinary question?", expected=paused["revision"]) is None
    resumed = control(scope, "resume", paused["revision"])
    finish = prepare(scope, "finish", "/vibe-check finish", expected=resumed["revision"])
    complete(scope, finish, "Proposed agreement")
    confirmed = prepare(scope, "confirm", "confirm agreement")
    complete(scope, confirmed, "Finished")
    assert vibe_check.controls(**scope)["status"] == "finished"
    state = prepare(scope, "next", "Explain a queue.", prefs={})
    assert state is None
    with database.SessionLocal() as db:
        assert db.get(database.Session, "chat").mimo_state["unrelated"] == {"preserved": True}


def test_entry_and_suggestions(scope):
    for text in ("> grill me on the plan", '"grill me on the plan"', "`/vibe-check`"):
        assert prepare(scope, "quote", text, prefs={**PREFS, "vibe_check_phrases": True}) is None
    assert not prepare(scope, "phrase-off", "grill me on the plan").active
    offer_turn = prepare(scope, "offer", "My proposal survives restarts without persistent storage.")
    assert offer_turn.suggestion
    complete(scope, offer_turn, "Vibe Check offer: Restart survival conflicts with memory-only storage.")
    offer = vibe_check.controls(**scope)
    assert offer["offer"]["id"] == "offer"
    assert not vibe_check.controls(**{**scope, "chat": "other"}).get("offer")
    control(scope, "dismiss", offer["revision"])
    assert prepare(scope, "no-repeat", "And it retries forever.") is None
    with pytest.raises(vibe_check.ReviewConflict, match="stale"):
        prepare(scope, "stale-offer", "/vibe-check accept-offer offer")
    direct = prepare(scope, "phrase-on", "grill me on the plan", prefs={**PREFS, "vibe_check_phrases": True})
    assert direct.active
    control(scope, "cancel", vibe_check.controls(**scope)["revision"])
    assert vibe_check.controls(**scope)["status"] == "cancelled"


def test_course_suspend_return_and_final(scope):
    start = prepare(scope, "review", "/vibe-check retry")
    complete(scope, start)
    request = treehouse_tutor.parse_request("turn this question into a course")
    course = prepare(scope, "course", "turn this question into a course", course_request=request)
    assert course.snapshot["suspended"] and course.snapshot["tutor"]["account"] == "subject"
    exam = treehouse_tutor.parse_request("give me a final exam")
    continued = prepare(scope, "exam", "give me a final exam", course_request=exam)
    assert continued.snapshot["tutor"]["id"] == course.snapshot["tutor"]["id"]
    assert continued.snapshot["tutor"]["phase"] == "final"
    returned = control(scope, "return", continued.snapshot["revision"])
    assert returned["status"] == "paused"
    assert returned["kind"] == "vibe"


def test_temporary_course_stays_in_ghost(scope):
    from core.models import Session
    ghost = Session("ghost", "Temporary Chat", "https://example.test", "test-model",
                    owner="alice", incognito=True)
    request = treehouse_tutor.parse_request("Make me a course about queues")
    start = vibe_check.prepare(**{**scope, "chat": ghost.id}, workspace="", root="ghost-first",
                               text="Make me a course about queues", course_request=request,
                               temporary=ghost)
    assert start.snapshot["tutor"]["temporary"]
    vibe_check.complete(**{**scope, "chat": ghost.id}, workspace="", turn=start,
                        text="[S1] Queues | Explain receipt loss.", temporary=ghost)
    assert vibe_check.controls(**{**scope, "chat": ghost.id}, temporary=ghost)["status"] == "active"
    with database.SessionLocal() as db:
        assert db.get(database.Session, ghost.id) is None


def test_queue_preserves_review_revision():
    from uuid import uuid4

    from src.openclank.browser_followups import _canonical

    request_id = str(uuid4())
    payload = {
        "requestID": request_id, "text": "Q1 yes", "uploadIDs": [],
        "turnPolicy": {"version": 1, "mode": "agent", "allowBash": False, "allowWebSearch": False,
                       "useWeb": False, "useResearch": False, "compareMode": False,
                       "incognito": False, "noMemory": True},
        "reviewRevision": 9,
    }
    marker, normalized = _canonical(payload)
    assert marker == request_id and normalized["reviewRevision"] == 9
    with pytest.raises(ValueError, match="review revision"):
        _canonical({**payload, "reviewRevision": -1})

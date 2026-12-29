from services.logging.projection import _actor_transfer


def test_actor_metadata_releases_only_qualified_current_same_session_ids():
    runs = (("session", "parent", 3), ("session", "child", 4))
    evidence = dict(sessionID="session", actorID="parent", executionRevision=3)
    order = dict(version=1, kind="handoff", childRevision=4)
    metadata = dict(actorTransfer=order, actorId="child", sessionId="session", workerBrief="private")
    operation = dict(action="run", prompt="private")
    state = dict(metadata=metadata, input=dict(operation=operation), status="running")
    part = dict(tool="actor", state=state)
    expected = dict(actorTransfer=dict(version=1, kind="handoff", actorId="child", executionRevision=4))
    assert _actor_transfer(part, evidence, runs) == expected
    for hidden in ((), runs[:1], runs[1:], (runs[0], ("foreign", "child", 4)), (runs[0], ("session","child",5))):
        assert _actor_transfer(part, evidence, hidden) == {}
    assert _actor_transfer({**part, "tool":"read"}, evidence, runs) == {}
    state["status"] = "completed"
    assert _actor_transfer(part, evidence, runs) == {}
    operation["action"] = "spawn"
    assert _actor_transfer(part, evidence, runs) == expected
    order["kind"] = "return"
    assert _actor_transfer(part, evidence, runs) == {}
    operation["action"] = "run"
    expected["actorTransfer"]["kind"] = "return"
    assert _actor_transfer(part, evidence, runs) == expected
    metadata.pop("actorTransfer")
    assert _actor_transfer(part, evidence, runs) == {}

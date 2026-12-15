from pathlib import Path

from services.memory.skills import SkillsManager
from src.openclank.native_installed_skills import NativeInstalledSkills


def test_installed_skill_load_binds_owner_publication_and_call(tmp_path):
    manager = SkillsManager(str(tmp_path))
    for owner in ("alice", "bob"):
        created = manager.add_skill(name="orchard-checklist", description="Prepare an orchard checklist", owner=owner,
                                    procedure=[f"Canonical instructions for {owner}"])
        skill_id = created["skill_id"]
        skill_dir = Path(manager._find_skill(skill_id, owner)[0]).parent
        references = skill_dir / "references"
        references.mkdir()
        (references / "guide.txt").write_text(f"Published reference {owner}", encoding="utf-8")
        templates = skill_dir / "templates"
        templates.mkdir()
        (templates / "plan.txt").write_text(f"Published template {owner}", encoding="utf-8")
        manager.set_necessity(skill_id, True, owner=owner)
        manager.set_audit(skill_id, "pass", worker_model="fixture", owner=owner,
                          results={"verdict": "pass", "confidence": 0.93, "issues": []})
        ready = manager.publish_readiness(skill_id, owner)
        assert manager.publish_skill(skill_id, owner, expected_revision=ready["revision"],
                                     expected_hash=ready["content_hash"], publisher=f"user:{owner}")
    view = NativeInstalledSkills(str(tmp_path), "alice", "")
    live = True

    def invoke(action, args, call="call_1"):
        return view.execute(action, args, call_id=call, current=lambda: live)

    [item] = invoke("list", {})["items"]
    args = {key: item[key] for key in ("name", "skillID", "revision", "contentHash")}
    args["explicit"] = False
    assert invoke("load", {**args, "contentHash": "0" * 64}) is None
    assert invoke("load", {**args, "skillID": manager.load_published(owner="bob")[0]["skill_id"]}) is None
    body = invoke("load", args)["body"]
    assert "Canonical instructions for alice" in body
    assert "references/guide.txt" in body
    assert "templates/plan.txt" in body
    assert invoke("load", {**args, "reference": "references/../SKILL.md"}, "invalid-reference") is None
    body = invoke("load", {**args, "reference": "references/guide.txt"}, "read-reference")["body"]
    assert "Published reference alice" in body and "Published reference bob" not in body
    body = invoke("load", {**args, "reference": "templates/plan.txt"}, "read-template")["body"]
    assert "Published template alice" in body and "Published template bob" not in body
    assert invoke("load", args) is None
    assert view.sources_current()
    live = False
    assert invoke("load", args, "call_2") is None
    assert manager.load_published(owner="alice")[0]["uses"] == 3
    assert manager.load_published(owner="bob")[0]["uses"] == 0


def test_native_installed_skill_metadata_requires_exact_current_account_domains(tmp_path, monkeypatch):
    from contextlib import contextmanager

    from services.memory import skill_history_capture
    from services.memory.skill_lifecycle import _SKILL_METADATA_SEAL, _SkillMetadataAuthority

    @contextmanager
    def fixture_capture(*args):
        yield {"action_id": "fixture-capture", "versions": []}

    monkeypatch.setattr(skill_history_capture, "capture_stage", fixture_capture)
    manager = SkillsManager(str(tmp_path))
    owner = "alice"
    skill_id = manager.add_skill(name="orchard", description="Prepare an orchard checklist", owner=owner,
        procedure=["Inspect apples"])["skill_id"]
    manager.set_necessity(skill_id, True, owner=owner)
    audit = {"verdict": "pass", "confidence": 0.93, "issues": []}
    manager.set_audit(skill_id, "pass", worker_model="fixture", owner=owner, results=audit)
    ready = manager.publish_readiness(skill_id, owner)
    assert manager.publish_skill(skill_id, owner, expected_revision=ready["revision"], expected_hash=ready["content_hash"],
        publisher=f"user:{owner}")
    domain = {"block_id": "orchard-domain", "revision": 2}
    current = True
    authority = _SkillMetadataAuthority(_SKILL_METADATA_SEAL, owner=owner, account_id="acct-a", actor="user:alice",
        current=lambda _: current, domains=lambda _, refs: refs == [domain])
    before = manager._metadata_review_snapshot(skill_id, owner, authority=authority)
    staged = manager._stage_reviewed_metadata(skill_id, owner=owner, authority=authority, expected_revision=before["revision"],
        expected_hash=before["content_hash"], expected_published=before["published"], request_key="fixture-domain",
        metadata={"name": "Orchard Check", "aliases": ["orchard-check"], "domain_refs": [domain]})
    manager._metadata_audit_commit(skill_id, owner=owner, authority=authority, expected_revision=staged["revision"],
        expected_hash=staged["content_hash"], expected_published=before["published"], verdict="pass", worker_model="fixture",
        results=audit, necessity={"necessary": True}, precision={"ok": True})
    assert manager.publish_skill(skill_id, owner, expected_revision=staged["revision"], expected_hash=staged["content_hash"],
        publisher="user:alice", _metadata_authority=authority)
    view = NativeInstalledSkills(str(tmp_path), owner, "")
    assert view.execute("list", {}, call_id="list", current=lambda: True)["items"] == []
    [item] = view.execute("list", {}, call_id="list", current=lambda: True, authority=authority)["items"]
    assert item["domainRefs"] == [domain] and "orchard-check" in item["aliases"]
    args = {key: item[key] for key in ("name", "skillID", "revision", "contentHash")} | {"explicit": False, "domain": domain}
    assert view.execute("load", {**args, "domain": {**domain, "revision": 1}},
        call_id="wrong-domain", current=lambda: True, authority=authority) is None
    assert "Inspect apples" in view.execute("load", args, call_id="load", current=lambda: True, authority=authority)["body"]
    assert manager.load_published(owner=owner, metadata_authority=authority)[0]["uses"] == 0
    assert view.sources_current(authority)
    current = False
    assert not view.sources_current(authority)

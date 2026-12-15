"""A workspace draft succeeds only with a complete linked set of qualified members."""

import hashlib
from types import SimpleNamespace

import pytest

from src.plan_files import plan_documents, refresh_plan_document
from src.openclank import workflow_artifact_set as workflow


def test_plan_layout_preserves_scope_links_and_user_notes():
    text = "# Shipping\n\n## Storage\n- [ ] Reload the saved draft\n## UI\n- [ ] Show the new state"
    docs = plan_documents(text, ".clanker/futures/stable.md")
    assert "stable/storage.md" in docs["metaplan", None]
    assert "[UI](ui.md)" in docs["ledger", None]
    assert "Homework" in docs["ledger", None]
    assert "Reload the saved draft" in docs["slice", "storage"]
    assert "../../futures/stable/storage.md" in docs["concern", "storage"]
    revised = plan_documents(text.replace("[ ]", "[x]"), ".clanker/futures/stable.md")
    existing = docs["slice", "storage"] + "\nOwner added evidence.\n"
    assert refresh_plan_document(existing, revised["slice", "storage"]) == revised["slice", "storage"] + "\nOwner added evidence.\n"
    edited = existing.replace("Reload the saved draft", "Reload every saved draft")
    assert refresh_plan_document(edited, revised["slice", "storage"]) == edited


def test_checklists_get_distinct_valid_names():
    files = plan_documents("# Checks\n- [x] Checkpoint\n- [ ] Checkpoint", ".clanker/futures/checks.md")
    assert ("slice", "work-checkpoint") in files and ("concern", "work-checkpoint-2") in files


@pytest.mark.asyncio
async def test_partial_set_resumes_with_original_members(monkeypatch):
    from src.openclank import transcript_projection
    content = "# Shipping\n## Storage\nRead after saving"
    plan = {"plan": content, "digest": "abc", "revision": 1, "status": "draft", "artifact_relpath": ".clanker/futures/shipping.md", "plan_files_pending": True,
            "artifact_association": {"members": {}}}
    files, writes = {}, []

    async def current():
        return True

    async def member(**request):
        role, name = request["role"], request["name"]
        key = role if name is None else role + ":" + name
        if request.get("read"):
            return {"state": "found", "text": files[key], "revision": fingerprint(files[key])}
        if role == "ledger" and not writes.count("ledger"):
            writes.append(key)
            return {"state": "unavailable"}
        text = request.get("file_text", request["text"])
        if files.get(key) != text:
            files[key] = text
            writes.append(key)
        plan["artifact_association"]["members"][key] = {"revision": fingerprint(text)}
        return {"state": "complete", "revision": fingerprint(text)}

    def fingerprint(text):
        return hashlib.sha256(text.encode()).hexdigest()

    monkeypatch.setattr(workflow, "get_mimo_state", lambda *args, **kwargs: {"plan_state": plan})
    monkeypatch.setattr(workflow, "_apply_member", member)
    monkeypatch.setattr(transcript_projection, "mutate_plan_state", lambda sid, owner, apply, **kwargs: apply(plan))
    args = dict(chat_id="chat", context=SimpleNamespace(owner_username="alice"), operation_id="root",
                initial_plan_allowed=True, role="metaplan", name=None, text=content, current=current,
                current_sync=lambda: True, status=False)
    assert (await workflow.apply(**args))["state"] == "partial"
    assert plan["plan_files_pending"] is True
    files["concern:storage"] += "\nKept by owner."
    plan["artifact_association"]["members"]["concern:storage"]["revision"] = fingerprint(files["concern:storage"])
    assert (await workflow.apply(**args))["state"] == "complete"
    assert "plan_files_pending" not in plan
    assert writes == ["metaplan", "slice:storage", "concern:storage", "ledger", "ledger"]
    assert files["concern:storage"].endswith("Kept by owner.")


@pytest.mark.asyncio
async def test_real_association_survives_revision_and_requires_complete_files(tmp_path, monkeypatch):
    from pathlib import Path
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from core.database import Base, Session
    from src import plan_approval
    from src.openclank import transcript_projection
    from src.openclank.files_host_provider import _path

    engine = create_engine(f"sqlite:///{tmp_path}/state.db")
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(transcript_projection, "SessionLocal", sessions)
    with sessions.begin() as db:
        db.add(Session(id="chat", name="Plan", endpoint_url="", model="m", owner="alice"))

    def resource(path):
        raw = path.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        return {"id": "resource-" + hashlib.sha256(str(path).encode()).hexdigest(), "ref": str(path),
                "revision": {"kind": "hostFingerprint", "value": f"sha256:{digest}:{len(raw)}"}}

    class Provider:
        async def stat(self, context, *, origin_id):
            path = Path(_path(origin_id))
            if not path.exists():
                raise FileNotFoundError
            return SimpleNamespace(kind="folder" if path.is_dir() else "file", origin_id=origin_id,
                                   capabilities={"open"})

    async def create(facade, context, **req):
        path = Path(req["parent_ref"]) / req["name"]
        with path.open("x") as handle:
            handle.write(req["text"])
        doc = resource(path)
        assert await req["bind"](doc, "file:" + str(path))
        return {"state": "complete", "resource": doc}

    async def replace(**req):
        path = Path(req["resource_ref"])
        assert resource(path)["revision"] == req["expected_revision"]
        path.write_text(req["text"])
        return {"state": "complete", "revision": resource(path)["revision"]}

    async def parent(facade, context, **req):
        (tmp_path / req["relative"]).parent.mkdir(parents=True, exist_ok=True)
        return True

    async def history(path):
        return "file:" + str(path)

    async def current():
        return True

    async def read(facade, context, **req):
        path = Path(req["resource_ref"])
        return {"state": "found", **resource(path), "text": path.read_text()}

    async def tag(context, **req):
        return "a" * 64

    from src.openclank import workflow_file_access
    monkeypatch.setattr(workflow_file_access, "ensure_workflow_parent", parent)
    monkeypatch.setattr(workflow, "workflow_read", read)
    monkeypatch.setattr(workflow, "workflow_create", create)
    monkeypatch.setattr(workflow, "workflow_replace", replace)
    monkeypatch.setattr(workflow, "qualified_workflow_object_tag", tag)
    facade = SimpleNamespace(_providers={"host": Provider()}, _resource=lambda ctx, _, entry, **kw:
        {"ref": _path(entry.origin_id), "revision": {}} if entry.kind == "folder" else resource(Path(_path(entry.origin_id))))
    args = dict(facade=facade, context=SimpleNamespace(owner_username="alice", owner_subject_id="account", workspace_id="ws"),
                chat_id="chat", workspace_root=str(tmp_path), subject={"kind": "root_operation", "ref": "root"},
                role="metaplan", name=None, operation_id="workflowop_" + "b"*64, text="# Export\n## Panel\nShow status",
                expected_revision=None, status=False, current=current, current_sync=lambda: True, history_identity=history,
                writer_session_id="engine", client_factory=lambda *_: None, history_root_id="root",
                history_root_path=str(tmp_path), initial_plan_allowed=True, expected_plan=(0,None,None))
    result = await workflow.apply(**args)
    assert result["state"] == "complete"
    plan = workflow.get_mimo_state("chat", owner="alice")["plan_state"]
    members = plan["artifact_association"]["members"]
    assert set(members) == {"metaplan", "ledger", "slice:panel", "concern:panel"}
    assert all((tmp_path / member["relative_path"]).is_file() for member in members.values())
    plan_approval.approve_plan("chat", "alice", revision=1, digest=plan["digest"], current_authority=lambda: True)
    concern = tmp_path / members["concern:panel"]["relative_path"]
    with concern.open("a") as handle:
        handle.write("Manually verified in the workspace.\n")
    args.update(text="# Export results\n## Panel\nShow status and errors", expected_revision=result["revision"],
                expected_plan=(1,plan["digest"],"approved"), operation_id="workflowop_"+"c"*64)
    assert (await workflow.apply(**args))["state"] == "complete"
    assert "Show status and errors" in (tmp_path / members["slice:panel"]["relative_path"]).read_text()
    latest = workflow.get_mimo_state("chat", owner="alice")["plan_state"]
    assert concern.read_text().endswith("Manually verified in the workspace.\n")
    assert latest["revision"] == 2 and latest["status"] == "draft"
    assert latest["artifact_association"]["members"]["metaplan"]["relative_path"] == ".clanker/futures/export.md"
    assert not plan_approval.approved_plan_state("chat", "alice")
    path = tmp_path / members["metaplan"]["relative_path"]
    args.update(text=path.read_text().replace("Show status and errors", "Show error details"),
                expected_revision=resource(path)["revision"], expected_plan=None,
                operation_id="workflowop_" + "d"*64)
    assert (await workflow.apply(**args))["state"] == "complete"
    assert path.read_text().count("## Plan files") == 1
    assert workflow.get_mimo_state("chat", owner="alice")["plan_state"]["plan"].endswith("Show error details")


def test_slice_fields_keep_explicit_requirements_and_ignore_code_examples():
    text = """# Export
## Reload
**Owner:** Dana
Status: Blocked
Dependencies: Implement the reader
### Intended outcome
Reopen the exported file without losing the title.
### Scope/files
`src/export.py`
### Acceptance criteria
- [ ] Save a named document, reopen it and compare the title.
### Verification
Run `pytest -k export_title`.

````markdown
## Not another concern
- [x] Not a completed task
Owner: Untrusted example
```
````
## Display status
Render the saved file name.
"""
    docs = plan_documents(text, ".clanker/futures/export.md")
    assert {key[1] for key in docs if key[0] == "slice"} == {"reload", "display-status"}
    first = docs["slice", "reload"]
    for expected in ("Owner: Dana", "Status: Blocked", "Dependencies: Implement the reader",
                     "## Intended outcome\n\nReopen the exported file", "## Scope and files\n\n`src/export.py`",
                     "## Acceptance criteria\n\n- [ ] Save a named document", "Run `pytest -k export_title`"):
        assert expected in first
    second = docs["slice", "display-status"]
    assert "Owner: Unspecified in the plan." in second and "Dependencies: Unspecified in the plan." in second
    assert "Reviewer check: compare the delivered result with “Display status”" in second
    assert "## Verification\n\nUnspecified in the plan." in second

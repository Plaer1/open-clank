"""Standalone Plan drafts use the same durable revision as browser approval."""

import asyncio
import hashlib
import json
from concurrent.futures import CancelledError as ThreadCancelledError
from types import SimpleNamespace


PLAN_UPDATE_DESCRIPTOR = {
    "name": "update_plan",
    "description": "Save the full plan draft for the user to review in Open Clank.",
    "parameters": {
        "type": "object",
        "required": ["plan"],
        "properties": {"plan": {"type": "string", "minLength": 1, "maxLength": 8192}},
        "additionalProperties": False,
    },
}

_ROOT_WORKFLOW_ROLES = ("metaplan", "ledger", "concern", "slice", "decision")
_WORKFLOW_REVISION = r"^sha256:[a-f0-9]{64}:(0|[1-9][0-9]*)$"
_WORKFLOW_OPERATION = r"^workflowop_[a-f0-9]{64}$"
WORKFLOW_ARTIFACT_DESCRIPTOR = {
    "name": "workflow_artifact",
    "description": "Read, write or check a Workspace plan artifact in Files and History. "
                   "Read the current revision before revising. Use status with the original operation ID "
                   "if a write outcome is unknown. A draft requires separate owner approval.",
    "parameters": {
        "type": "object",
        "oneOf": [
            {"type": "object", "additionalProperties": False,
             "properties": {"operation": {"const": operation}, "role": {"enum": list(_ROOT_WORKFLOW_ROLES)},
                            "name": {"type": ["string", "null"], "maxLength": 60}, **fields},
             "required": ["operation", "role", "name", *fields]}
            for operation, fields in (
                ("read", {}),
                ("status", {"operationID": {"type": "string", "pattern": _WORKFLOW_OPERATION}}),
                ("write", {"text": {"type": "string", "minLength": 1, "maxLength": 8192},
                           "expectedRevision": {"oneOf": [{"type": "null"}, {
                               "type": "object", "additionalProperties": False,
                               "required": ["kind", "value"],
                               "properties": {"kind": {"const": "hostFingerprint"},
                                              "value": {"type": "string", "pattern": _WORKFLOW_REVISION}},
                           }]}}),
            )
        ],
    },
}


def workflow_tool_descriptor(*, delegated_role=None):
    descriptor = WORKFLOW_ARTIFACT_DESCRIPTOR
    operations = descriptor["parameters"]["oneOf"]
    if delegated_role is None:
        question = {"type": "object", "additionalProperties": False,
                    "required": ["operation", "role", "name", "text", "expectedRevision"],
                    "properties": {"operation": {"const": "write"}, "role": {"const": "homework"},
                                   "name": {"type": "null"}, "expectedRevision": {"type": "null"},
                                   "text": {"type": "string", "minLength": 1, "maxLength": 512}}}
        return {**descriptor,
                "description": descriptor["description"] + " Write one question for the owner in the chat Homework section using role homework, name null and expectedRevision null. "
                "For an approved assigned slice, role decision (name null) appends to its ledger. Read the revision first. "
                "Write JSON with slice, criterion, kind, change, reason, followUpTaskID, supersedes and reconstructed. "
                "Kinds are deferral, shortcut, redeferral, correction, supersession, scope_request and check_skipped. "
                "Use an existing open task for a deferral or shortcut. Use null for absent references and false for a contemporaneous report.",
                "parameters": {**descriptor["parameters"], "oneOf": [*operations, question]}}
    return {**descriptor, "description": f"Read, write or check the admitted workflow {delegated_role} artifact.",
            "parameters": {**descriptor["parameters"], "oneOf": [
                {**schema, "properties": {**schema["properties"], "role": {"const": delegated_role},
                                          "name": {"type": "null"}}} for schema in operations
            ]}}


class NativePlanDraft:
    def __init__(self, *, owner, chat, root, current, previous, workspace_writer=None):
        self.owner = owner
        self.chat = chat
        self.root = root
        self.current = current
        self.changed = asyncio.Event()
        self.latest = None
        self.revision = previous.get("revision", 0)
        self.digest = previous.get("digest")
        self.status = previous.get("status")
        self.lock = asyncio.Lock()
        self.workspace_writer = workspace_writer

    async def invoke(self, arguments, identity, turn_current):
        from src.plan_approval import save_plan_draft

        if (not isinstance(identity, dict) or identity.get("actorID") != "main"
                or identity.get("rootOperationID") != self.root or identity.get("innerTurnID") != self.root
                or type(arguments) is not dict or set(arguments) != {"plan"}
                or type(arguments["plan"]) is not str or not arguments["plan"].strip()
                or len(arguments["plan"]) > 8192 or "\0" in arguments["plan"]):
            return None

        def current():
            return turn_current() and self.current()

        async with self.lock:
            if not current():
                return None
            if self.workspace_writer is not None:
                result = await self.workspace_writer.save(
                    arguments["plan"], identity, current, expected=(self.revision, self.digest, self.status),
                )
                if result is None:
                    return json.dumps({"status": "unavailable", "message": "The workspace plan writer could not verify the update."}), current
            else:
                # The canonical transaction uses busy_timeout=0. Keep the
                # account admission check on its owning event loop.
                result = save_plan_draft(
                    self.chat, self.owner, arguments["plan"], current_authority=current,
                    expected_revision=self.revision, expected_digest=self.digest, expected_status=self.status,
                )
            self.latest = result
            self.revision, self.digest = result["revision"], result["digest"]
            self.status = result["status"]
            self.changed.set()
        return json.dumps({key: result[key] for key in ("digest", "revision", "status")}), current


class NativeWorkspacePlanWriter:
    """Supply the canonical workflow writer with exact native root authority."""

    def __init__(self, *, state, owner, account, chat, workspace, workspace_id):
        self.state, self.owner, self.account, self.chat = state, owner, account, chat
        self.workspace, self.workspace_id = workspace, workspace_id

    async def save(self, text, identity, current, *, expected):
        from src.openclank.transcript_projection import get_mimo_state

        result = await self._apply(text, identity, current, role="metaplan", expected=expected)
        if result.get("state") != "complete" or not current():
            return None
        current_plan = get_mimo_state(self.chat, owner=self.owner).get("plan_state") or {}
        if current_plan.get("plan_files_pending") or current_plan.get("plan") != text.strip():
            return None
        artifact = ((current_plan.get("artifact_association") or {}).get("members") or {}).get("metaplan") or {}
        return current_plan if artifact.get("revision") == result.get("revision") else None

    async def snapshot(self, identity, current):
        from src.openclank.transcript_projection import get_mimo_state

        before = get_mimo_state(self.chat, owner=self.owner).get("plan_state")
        snapshot = await self._apply(None, identity, current, role=None, operation="snapshot")
        if (not isinstance(before, dict) or not current()
                or get_mimo_state(self.chat, owner=self.owner).get("plan_state") != before):
            return {}
        return {**snapshot, "_plan": self._snapshot_revision(before)}

    @staticmethod
    def _snapshot_revision(plan):
        association = plan.get("artifact_association") or {}
        digest = hashlib.sha256(json.dumps(association, ensure_ascii=False,
                                          sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        return plan.get("revision"), plan.get("digest"), digest

    def checkpoint_baseline(self, expected_revision):
        from src.openclank.transcript_projection import get_mimo_state

        plan = get_mimo_state(self.chat, owner=self.owner).get("plan_state") or {}
        association = plan.get("artifact_association") or {}
        members = association.get("members") or {}
        checkpoint = members.get("checkpoint") or {}
        if (plan.get("status") == "cleared" or association.get("account_id") != self.account
                or association.get("workspace_id") != self.workspace_id or not members.get("metaplan")
                or checkpoint.get("pending_write") is not None
                or (association.get("create_intents") or {}).get("checkpoint") is not None and not checkpoint
                or checkpoint.get("revision") != expected_revision):
            return None
        return self._snapshot_revision(plan)

    async def planned_scope(self, path, current):
        """Re-read only the approved metaplan and assigned canonical slice."""
        from src.openclank.files_facade import ProviderContext
        from src.openclank.transcript_projection import get_mimo_state
        from src.openclank.workflow_checks import approved_scope, requirements
        from src.openclank.workflow_memory_links import read_current_member
        from src.openclank.workspace_policy_service import resolve_owned_workspace

        plan = get_mimo_state(self.chat, owner=self.owner).get("plan_state") or {}
        entries = requirements(plan)
        if not entries:
            return None
        scope = approved_scope(plan, self.account, self.workspace_id)
        name = path.rsplit("/", 1)[-1].removesuffix(".md")
        if scope is None or name not in entries:
            raise ValueError("Approved workflow assignment unavailable")
        state = self.state
        auth, repository = state.auth_manager, state.files_policy_repository
        factory = state.files_facade_factory
        generation = repository.generation()
        context = ProviderContext(self.account, self.owner, generation, bool(auth.is_admin(self.owner)), self.workspace_id)
        facade = factory(SimpleNamespace(app=SimpleNamespace(state=state)), context)
        selected = resolve_owned_workspace(repository, workspace_id=self.workspace_id, owner_username=self.owner,
                    auth_manager=auth, purpose="agent_workspace", observation_only=True)
        members = plan["artifact_association"]["members"]
        keys = ("metaplan", "slice:" + name)

        async def valid():
            latest = get_mimo_state(self.chat, owner=self.owner).get("plan_state") or {}
            latest_members = (latest.get("artifact_association") or {}).get("members") or {}
            return (current() is True and selected.path == self.workspace and state.files_policy_repository is repository
                    and state.auth_manager is auth and state.files_facade_factory is factory and repository.generation() == generation
                    and auth.account_id(self.owner) == self.account and auth.username_for_account_id(self.account) == self.owner
                    and approved_scope(latest, self.account, self.workspace_id) == scope
                    and all(latest_members.get(key) == members[key] for key in keys))

        if members["slice:" + name].get("relative_path") != path:
            raise ValueError("Approved workflow slice changed")
        for key in keys:
            await read_current_member(host=facade._providers["host"], facade=facade, files=context, root=self.workspace,
                                      member=members[key], current=valid, max_bytes=24 * 1024)
        if not await valid():
            raise ValueError("Approved workflow plan changed")
        return plan, scope

    async def invoke(self, arguments, identity, current, *, retain_authority=None, task_ref=None, message_id=None,
                     checkpoint_source=None, checkpoint_revision=None, checkpoint_plan=None):
        from jsonschema import Draft7Validator
        from src.plan_approval import validate_workflow_member_name

        delegated = "checkpoint" if checkpoint_source is not None else "progress" if task_ref is not None else None
        if (not current() or not isinstance(identity, dict)
                or (delegated is None and (identity.get("actorID") != "main"
                    or identity.get("innerTurnID") != identity.get("rootOperationID")))
                or not Draft7Validator(workflow_tool_descriptor(delegated_role=delegated)["parameters"]).is_valid(arguments)
                or (checkpoint_source is not None and (
                    arguments["operation"] == "write" and arguments["expectedRevision"] != checkpoint_revision
                    or checkpoint_plan is None))):
            return None
        role, name = arguments["role"], arguments["name"]
        if task_ref is not None:
            task = ["openclank.workflow.task-ref.v1", task_ref["sessionID"], task_ref["taskID"], task_ref["assignmentEventID"]]
            name = "task-" + hashlib.sha256(json.dumps(task, separators=(",", ":")).encode()).hexdigest()
        try:
            if role == "decision":
                if name is not None:
                    return None
            elif role != "homework":
                validate_workflow_member_name(role, name)
        except ValueError:
            return None
        operation, text = arguments["operation"], arguments.get("text")
        if text is not None and (not text.strip() or "\0" in text):
            return None
        result = await self._apply(text, identity, current, role=role, name=name, operation=operation,
                                   original_id=arguments.get("operationID"), expected_revision=arguments.get("expectedRevision"),
                                   retain_authority=retain_authority, task_ref=task_ref, message_id=message_id,
                                   checkpoint_source=checkpoint_source, checkpoint_plan=checkpoint_plan)
        output = json.dumps(result, ensure_ascii=False)
        if len(output.encode("utf-8")) > 24 * 1024:
            output = json.dumps({"state": "unavailable", "message": "The workflow artifact exceeds the native result limit."})
        return output, current

    async def _apply(self, text, identity, current, *, role, name=None, operation="write", original_id=None,
                     expected=None, expected_revision=None, retain_authority=None, task_ref=None, message_id=None,
                     checkpoint_source=None, checkpoint_plan=None):
        from src.openclank.files_facade import ProviderContext
        from src.openclank.files_host_provider import host_origin_for_path
        from src.openclank.transcript_projection import get_mimo_state
        from src.openclank.workflow_agent_client import WorkflowAgentFilesClient
        from src.openclank.workflow_artifact_set import apply
        from src.openclank.workflow_file_access import lookup_workflow_history_identity, select_workflow_history_root
        from src.openclank.workspace_policy_service import resolve_owned_workspace

        state = self.state
        auth, repository = state.auth_manager, getattr(state, "files_policy_repository", None)
        factory, history = getattr(state, "files_facade_factory", None), getattr(state, "history_supervisor", None)
        unavailable = {"state": "unavailable"}
        if repository is None or not callable(factory) or history is None or not current():
            return unavailable
        fields = {"sessionID": "session_id", "rootOperationID": "root_operation_id", "actorID": "actor_id",
                  "executionRevision": "execution_revision", "innerTurnID": "inner_turn_id"}
        expected_identity = fields.keys() if operation == "snapshot" else fields.keys() | {"toolCallID"}
        if set(identity) != expected_identity:
            return unavailable
        initial = get_mimo_state(self.chat, owner=self.owner).get("plan_state") or {}
        if expected is not None and (initial.get("revision", 0), initial.get("digest"), initial.get("status")) != expected:
            # Resume only the exact unfinished text, still fenced to the current workspace/set below.
            if not initial.get("plan_files_pending") or initial.get("plan") != text.strip() or initial.get("status") != "draft":
                return unavailable
            expected = (initial["revision"], initial["digest"], initial["status"])
        generation = repository.generation()

        def binding():
            return resolve_owned_workspace(repository, workspace_id=self.workspace_id, owner_username=self.owner,
                auth_manager=auth, purpose="agent_workspace", observation_only=True)

        try:
            workspace_binding = binding()
        except (OSError, RuntimeError, ValueError):
            return unavailable
        if workspace_binding.path != self.workspace:
            return unavailable

        def current_sync():
            try:
                return (current() and state.auth_manager is auth and state.files_policy_repository is repository
                        and state.history_supervisor is history and state.files_facade_factory is factory
                        and repository.generation() == generation)
            except (OSError, RuntimeError, ValueError):
                return False

        async def current_scope():
            try:
                if not current_sync() or await asyncio.to_thread(binding) != workspace_binding or not current_sync():
                    return False
                if checkpoint_plan is not None:
                    plan = get_mimo_state(self.chat, owner=self.owner).get("plan_state") or {}
                    return plan.get("status") != "cleared" and (plan.get("revision"), plan.get("digest")) == checkpoint_plan[:2]
                return True
            except (OSError, RuntimeError, ValueError):
                return False

        owner_loop = asyncio.get_running_loop()

        def client_current():
            # The Files client validates its process binding from a worker
            # thread. Account admission belongs to the original event loop.
            try:
                if asyncio.get_running_loop() is owner_loop:
                    return current_sync()
            except RuntimeError:
                pass
            if not owner_loop.is_running():
                return False
            check = current_scope()
            try:
                pending = asyncio.run_coroutine_threadsafe(check, owner_loop)
            except RuntimeError:
                check.close()
                return False
            try:
                return pending.result(timeout=2)
            except (TimeoutError, ThreadCancelledError):
                pending.cancel()
                return False

        if role == "homework":
            from src.openclank.workflow_homework import add_agent_question
            if operation != "write" or identity["actorID"] != "main" or not await current_scope():
                return unavailable
            try:
                return await asyncio.to_thread(add_agent_question, chat=self.chat, owner=self.owner,
                    account=self.account, workspace=self.workspace_id, title=text, current=client_current)
            except (KeyError, PermissionError, RuntimeError, ValueError):
                return unavailable
        context = ProviderContext(self.account, self.owner, generation, bool(auth.is_admin(self.owner)), self.workspace_id)
        facade = factory(SimpleNamespace(app=SimpleNamespace(state=state)), context)
        provider = facade._providers.get("host")
        if provider is None:
            return unavailable
        try:
            root = await select_workflow_history_root(provider, context, repository=repository, workspace=self.workspace,
                                                      chat=self.chat, current=current_scope)
        except (OSError, RuntimeError, ValueError):
            return unavailable
        root_origin = host_origin_for_path(root["root"])

        async def history_identity(path):
            return await lookup_workflow_history_identity(provider, context, root_origin_id=root_origin,
                root_revision=None, path=path, history_supervisor=history, current=current_scope,
                workspace_root=self.workspace, chat_id=self.chat)

        if operation == "snapshot":
            from src.openclank.workflow_artifacts import read_workflow_snapshot

            return await read_workflow_snapshot(facade=facade, context=context, chat=self.chat, workspace=self.workspace,
                identity=identity, current=current_scope, current_sync=current_sync, history_identity=history_identity,
                history_root_id=root["root_id"], history_root_path=root["root"])

        writer = {name: identity[key] for key, name in fields.items()}
        source = writer if checkpoint_source is None else {name: checkpoint_source[key] for key, name in fields.items()}

        def client_factory(path, native_binding):
            return WorkflowAgentFilesClient(self.owner, self.workspace, workspace_id=self.workspace_id,
                chat_id=self.chat, account_id=self.account, writer=writer, source=source,
                tool_call_id=identity["toolCallID"], operation_id=native_binding["operation_id"],
                request_digest=native_binding["request_digest"], target=path, current_sync=client_current,
                history_root_id=root["root_id"], history_root_path=root["root"])

        token = ["openclank.workflow.operation.v1", self.account, *writer.values(), identity["toolCallID"]]
        operation_id = original_id or "workflowop_" + hashlib.sha256(json.dumps(
            token, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
        if expected is not None:
            association = initial.get("artifact_association") or {}
            member = (association.get("members") or {}).get("metaplan") or {}
            expected_revision = member.get("revision")
        artifact_arguments = dict(facade=facade, context=context, chat_id=self.chat, workspace_root=self.workspace,
            subject={"kind": "root_operation", "ref": identity["rootOperationID"]}, role=role, name=name,
            operation_id=operation_id, text=text, expected_revision=expected_revision, status=operation == "status",
            current=current_scope, current_sync=current_sync, history_identity=history_identity,
            writer_session_id=identity["sessionID"], client_factory=client_factory, history_root_id=root["root_id"],
            history_root_path=root["root"], initial_plan_allowed=role == "metaplan",
            writer_identity=identity, expected_plan=expected, read=operation == "read", task_ref=task_ref)
        if role == "decision":
            from src.openclank.foreground_admission import native_foreground_supervisor
            from src.openclank.workflow_artifact_set import apply_decision

            return await apply_decision(request=artifact_arguments, operation=operation, identity=identity,
                                        supervisor=native_foreground_supervisor(state))
        progress_source = None
        if task_ref is not None and operation == "write":
            from src.openclank.workflow_contributions import record_progress

            if not await current_scope():
                return unavailable
            progress_source = {**identity, "messageID": message_id}
            try:
                record_progress(self.chat, owner=self.owner, account=self.account, workspace=self.workspace_id,
                                task_ref=task_ref, source=progress_source, operation=operation_id, current=current_sync)
            except (KeyError, RuntimeError, ValueError):
                return unavailable
        result = await apply(**artifact_arguments)
        if await current_scope():
            if progress_source is not None:
                try:
                    record_progress(self.chat, owner=self.owner, account=self.account, workspace=self.workspace_id,
                                    task_ref=task_ref, source=progress_source, operation=operation_id,
                                    current=current_sync, outcome=result)
                except (KeyError, RuntimeError, ValueError):
                    return {"state": "unknown", "operationID": operation_id}
            if retain_authority is not None and result.get("state") in {"complete", "found"}:
                selector = None
                if operation == "write" and role != "progress" and result.get("state") == "complete":
                    plan = get_mimo_state(self.chat, owner=self.owner).get("plan_state") or {}
                    association = plan.get("artifact_association") or {}
                    key = role if name is None else f"{role}:{name}"
                    member = (association.get("members") or {}).get(key)
                    if (isinstance(member, dict) and member.get("pending_write") is None
                            and member.get("revision") == result.get("revision")
                            and association.get("account_id") == self.account
                            and association.get("workspace_id") == self.workspace_id
                            and association.get("plan_revision") == plan.get("revision")
                            and association.get("plan_digest") == plan.get("digest")
                            and result.get("operationID") == operation_id):
                        selector = {"version": 1, "kind": "workflow-member", "account": self.account, "chat": self.chat,
                                    **identity, "operationID": operation_id, "artifactSetID": association["artifact_set_id"],
                                    "planRevision": plan["revision"], "planDigest": plan["digest"],
                                    "role": role, "name": name, "revision": result["revision"]}
                    if role == "concern" and "openclank-workflow-v1" in plan.get("plan", ""):
                        from src.openclank.workflow_checks import remember_output
                        try:
                            remember_output(owner=self.owner, workspace=self.workspace_id, selector=selector,
                                            current=current_sync)
                        except (KeyError, RuntimeError, ValueError):
                            # Advisory verification can remain unavailable after the Files write settles.
                            pass
                retain_authority(current_scope, selector)
            return result
        return {"state": "unknown", "operationID": operation_id} if operation == "write" else unavailable

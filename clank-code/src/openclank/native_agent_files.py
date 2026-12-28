"""Native Agent Files operations under the original tool receipt."""

from __future__ import annotations

import asyncio
import difflib
import json
import mimetypes
from types import SimpleNamespace

from src.openclank.files_facade import ProviderContext
from src.openclank.files_service_client import _checkpoint_owned_thread
from src.openclank.ordinary_agent_client import OrdinaryWriterClient
from src.openclank.ordinary_create import managed_create_binding, prepare_managed_create
from src.openclank.ordinary_managed_files import qualified_locator, read_existing
from src.openclank.ordinary_managed_replace import original_binding, prepare


def _line_counts(observed):
    """Count this committed edit. Skip expensive comparisons on large replacements."""
    after = observed["content"].decode("utf-8").splitlines(keepends=True)
    if observed["kind"] == "create":
        return {"added": len(after), "removed": 0}
    if "prior_text" not in observed:
        return None
    before = observed["prior_text"].splitlines(keepends=True)
    if len(before) + len(after) > 4000:
        return None
    matches = difflib.SequenceMatcher(None, before, after).get_matching_blocks()
    shared = sum(match.size for match in matches)
    return {"added": len(after) - shared, "removed": len(before) - shared}


def _review_context(scope, origin, current):
    from src.agent_tools.filesystem_tools import FileApprovalAuthority, current_file_approval

    approval = FileApprovalAuthority(scope.owner, scope.account, scope.chat, scope.workspace_id,
                                    tuple(origin.items()), current)

    async def progress(payload):
        data = payload.get("data", {})
        pending = current_file_approval(data.get("request_id"), owner=scope.owner, session_id=scope.chat,
                                        account_id=scope.account)
        if pending is None or pending.authority is not approval:
            raise ValueError("Files approval unavailable")
        await scope._progress(payload, current)

    return {"owner": scope.owner, "session_id": scope.chat, "workspace": scope.workspace,
            "authority_workspace_id": scope.workspace_id, "file_approval_authority": approval,
            "approval_once_only": getattr(scope, "private", False),
            "progress_cb": progress, "interaction_policy": getattr(scope, "interaction_policy", "interactive")}


async def write_or_edit(scope, tool, arguments, *, origin, digest, repository, generation, current, source_current_sync):
    factory = getattr(scope.state, "files_facade_factory", None)
    history = getattr(scope.state, "history_supervisor", None)
    if not callable(factory) or history is None or not callable(source_current_sync) or not await current():
        return None
    context = ProviderContext(scope.account, scope.owner, generation, False, scope.workspace_id)
    provider = factory(SimpleNamespace(app=SimpleNamespace(state=scope.state)), context)._providers.get("host")
    if provider is None:
        return None
    action = "write" if tool == "write_file" else "edit"
    expected = arguments.get("expected_fingerprint")
    if action == "write":
        if arguments.get("status_only") or arguments.get("create_only") or "operation_id" in arguments or "parent_revision" in arguments:
            return {"error": "Use the original native file operation receipt for reconciliation.", "exit_code": 1}
        args = {"content": arguments["content"], "expectedFingerprint": expected}
    else:
        args = {"oldText": arguments["old_string"], "newText": arguments["new_string"],
                "replaceAll": arguments.get("replace_all", False), "expectedFingerprint": expected}
    workspace = scope.workspace

    async def authorized():
        return (getattr(scope.state, "files_facade_factory", None) is factory
                and getattr(scope.state, "history_supervisor", None) is history and await current())

    observed = await read_existing(
        provider=provider, context=context, repository=repository, workspace=workspace, chat=scope.chat,
        requested_path=arguments["path"], action=action, args=args, current=authorized,
    )
    receipt_scope = scope.workspace_id or "personal:" + scope.chat
    path = observed["path"]
    create = observed["kind"] == "create"
    if create:
        recovery, binding, receipt = managed_create_binding(
            account=scope.account, workspace=receipt_scope, session=scope.chat, origin=origin,
            invocation_digest=digest, path=path, parent_revision=observed["parent_revision"], content=observed["content"],
        )
        operation, request_digest = recovery["operation_id"], recovery["request_digest"]
    else:
        operation, request_digest, binding, receipt = original_binding(
            account=scope.account, workspace=receipt_scope, origin=origin, invocation_digest=digest, path=path,
            expected=observed["expected"], content=observed["content"],
        )
    from src.agent_tools.filesystem_tools import _require_file_approval

    category = "file_create" if create else "file_edit" if action == "edit" else "file_overwrite"
    try:
        # Consent binds the action and canonical path. Commit still checks the unique write receipt.
        await _require_file_approval(category, ctx=_review_context(scope, origin, authorized),
            owner=scope.owner, workspace=workspace, source=path,
            legacy_prompt=False)
    except PermissionError as error:
        return {"error": str(error), "exit_code": 1}
    loop = asyncio.get_running_loop()
    live = True
    if not await authorized():
        return None

    def current_sync():
        if not live or not loop.is_running():
            return False
        try:
            on_original_loop = asyncio.get_running_loop() is loop
        except RuntimeError:
            on_original_loop = False
        if on_original_loop:
            return (source_current_sync() and repository.generation() == generation
                    and getattr(scope.state, "files_facade_factory", None) is factory
                    and getattr(scope.state, "history_supervisor", None) is history)
        pending = asyncio.run_coroutine_threadsafe(authorized(), loop)
        try:
            return live and pending.result(timeout=2)
        except (ValueError, RuntimeError, OSError):
            pending.cancel()
            return False

    client = OrdinaryWriterClient(
        scope.owner, workspace, workspace_id=scope.workspace_id, chat_id=scope.chat,
        history_root_id=observed["root"]["root_id"], history_root_path=observed["root"]["root"],
        account_id=scope.account, origin=origin, canonical_tool=tool, operation_id=operation,
        native_digest=binding["request_digest"], invocation_digest=digest, target=path, current_sync=current_sync,
    )
    owned = None
    common = dict(client=client, repository=repository, account=scope.account, workspace=receipt_scope,
                  generation=generation, path=path, content=observed["content"], current=authorized,
                  binding=binding, receipt=receipt)
    try:
        if create:
            owned = await prepare_managed_create(**common, session=scope.chat, recovery=recovery)
        else:
            owned = await prepare(**common, operation=operation, request_digest=request_digest)
        if owned is None or not await authorized():
            return None
        result = await owned.apply()
        if result.get("state") != "complete":
            return {"state": "unknown", "operationID": operation}
        fingerprint = f"sha256:{binding['desired_sha256']}:{binding['desired_size']}"
        locator = await qualified_locator(
            provider=provider, context=context, workspace=workspace, chat=scope.chat, root=observed["root"], path=path,
            action_id=binding["action_id"], origin=origin, expected=observed["expected"], fingerprint=fingerprint,
            operation=observed["kind"], tool=tool, history_supervisor=history, current=authorized,
        )
        if not await authorized():
            return None
        counts = await asyncio.to_thread(_line_counts, observed)
        if not await authorized():
            return None
        return {"state": "applied", "action": action, "actionRef": locator, "fingerprint": fingerprint,
                **({"lineCounts": counts} if counts is not None else {}),
                "file": {"path": path, "mediaType": mimetypes.guess_type(path)[0] or "text/plain",
                         "bytes": binding["desired_size"], "lines": observed["lines"], "newline": observed["newline"]}}
    finally:
        live = False
        if owned is not None:
            await _checkpoint_owned_thread(owned.abort_unissued)


async def manage_files(scope, arguments, *, origin, current):
    from src.agent_tools.filesystem_tools import ManageFilesTool
    from src.tool_execution import _active_workspace

    if arguments["action"] == "restore":
        return {"error": "Restore from the Files trash so the Host can bind the exact retained entry.", "exit_code": 1}
    context = _review_context(scope, origin, current)
    if not await current():
        return None
    token = _active_workspace.set(scope.workspace)
    try:
        result = await ManageFilesTool().execute(json.dumps(arguments, ensure_ascii=False), context)
    finally:
        _active_workspace.reset(token)
    return result if await current() else None

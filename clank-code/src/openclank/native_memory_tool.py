"""Native Chat's explicit Memery search under its admitted Host guard."""
import asyncio
import json
import secrets
from dataclasses import asdict

from src.memory_provider import RecallInvocation
from src.openclank.memery_preferences import owner_preferences
from src.openclank.memory_policy import STORE
from src.openclank.memory_recall_format import format_qualified_search


class NativeMemoryTool:
    def __init__(self, attempt, *, enabled, workspace_id, write_current):
        self.attempt = attempt
        self.enabled = enabled
        self.workspace_id = workspace_id
        self.write_current = write_current
        self._prepared = {}

    def current(self):
        attempt = self.attempt
        owner = attempt.owner
        state = attempt.lane.state
        auth = attempt.proof._auth
        try:
            return (
                self.enabled and attempt.current() and state.auth_manager is auth
                and auth.get_privileges(owner).get("can_manage_memory") is True
                and STORE.read_eligibility(owner, read_privilege=True, write_privilege=True,
                    incognito=False, no_memory=False, compare_mode=False).get("read_allowed") is True
            )
        except (ValueError, RuntimeError, PermissionError):
            return False

    async def execute(self, args, identity, operation_current, *, write_allowed):
        operation = args.get("operation")
        try:
            if operation == "manage":
                return await self.manage(args, identity, operation_current, write_enabled=write_allowed)
            if operation in {"save", "status"}:
                return await self.inferred(args, identity, operation_current, write_enabled=write_allowed)
            if operation in {"prepared_page", "prepared_hydrate", "snapshot_read"}:
                return await self.prepared(args, identity, operation_current)
            return await self.search(args, identity)
        except (KeyError, ValueError, RuntimeError, TypeError, OSError):
            return None

    async def inferred_unavailable(self, operation_current):
        async def recheck():
            return self.current() and await operation_current()

        return (json.dumps({"state": "unavailable"}), recheck) if await recheck() else None

    async def prepared(self, args, identity, operation_current):
        from src.openclank.managed_protocol import (
            ManagedMethodValidationError, validate_managed_method_request, validate_managed_method_result,
        )
        from src.openclank.memory_job_admission import _completed_turn_thread
        from src.openclank.memory_policy_projection import policy_coordinator

        operation = args["operation"]
        method = "_openclank/session/v1/memory/prepared"
        page = operation == "prepared_page"
        allowed = {"operation", "kind", "cursor", "limit"} if page else {"operation", "kind", "token"}
        if set(args) - allowed:
            return None
        try:
            read = await asyncio.to_thread(validate_managed_method_request, method, {
                **{key: identity[key] for key in ("sessionID", "rootOperationID", "actorID", "executionRevision", "innerTurnID")},
                "kind": args.get("kind"),
                "action": {"prepared_page": "page", "prepared_hydrate": "hydrate", "snapshot_read": "snapshot_read"}[operation],
                "cursor": args.get("cursor"), "limit": args.get("limit", 16) if page else None, "token": args.get("token"),
            })
        except ManagedMethodValidationError:
            return None
        attempt = self.attempt
        owner, account = attempt.owner, attempt.proof.account_id
        state, provider = attempt.lane.state, attempt.lane.provider
        target = attempt.fence.binding
        coordinator = policy_coordinator()
        if (coordinator is None or coordinator.projection is not getattr(state, "memory_policy_projection", None)
                or target.source_account_id != account or target.memory_owner != provider._scope(owner).owner
                or target.memory_workspace != provider._workspace_id or not self.current()):
            return None
        refs = await asyncio.to_thread(coordinator.checked_refs, owner, account, target.memory_workspace)

        async def current():
            return (self.current() and await operation_current() and policy_coordinator() is coordinator
                    and await asyncio.to_thread(coordinator.checked_refs, owner, account, target.memory_workspace) == refs
                    and self.current())

        kind = read["kind"]
        actor = (identity["actorID"], identity["executionRevision"], identity["innerTurnID"])
        selector = read["cursor"] if page else read["token"]
        expected = self._prepared.get(selector) if selector else None
        snapshot_read = operation == "snapshot_read"
        selected_type = "cursor" if page else "snapshot" if snapshot_read else "item"
        if not await current() or (selector is not None and (expected is None or expected[:3] != (actor, kind, selected_type))):
            return None
        selected = expected[3] if expected else None
        async def snapshot(item, offset=0, proof=None):
            from src.openclank.account_request_barrier import UtilityLifetime
            from src.openclank.prepared_discovery import PreparedUnavailable, read_prepared_snapshot

            barrier = attempt.proof._barrier
            admission = await barrier.acquire(owner)
            key = secrets.token_urlsafe(24)
            utility = UtilityLifetime(barrier, admission, owner, account, "prepared-snapshot-read", key, key, attempt.proof._auth)
            try:
                await barrier.bind_utility(admission, utility)

                async def assert_current():
                    if not await barrier.is_live(owner, admission) or not await current():
                        raise PreparedUnavailable("Native snapshot authority changed")

                async def native():
                    result = await knowledge(expected=item, read_ticket={})
                    if (type(result) is not dict or result.get("state") != "ready"
                            or result.get("item") != item or type(result.get("body")) is not str):
                        raise PreparedUnavailable("Native snapshot item changed")
                    return result

                return await read_prepared_snapshot(item=item, offset=offset, proof=proof, account=account,
                    provider=provider, authority=utility, current=assert_current, native=native)
            finally:
                release = asyncio.create_task(barrier.release(admission))
                while not release.done():
                    try:
                        await asyncio.shield(release)
                    except asyncio.CancelledError:
                        continue
                release.result()
                utility.settled = True

        async def knowledge(*, expected=None, cursor=None, limit=1, read_ticket=None):
            return await provider._host_prepared_knowledge_read(owner=target.memory_owner,
                workspace_id=target.memory_workspace, account_id=account, policy_projection=refs, limit=limit,
                cursor=cursor, expected=expected, deadline=asyncio.get_running_loop().time() + 1.0,
                read_ticket=read_ticket)

        def retain(kind, payload):
            if len(self._prepared) >= 128:
                raise ValueError("Native prepared selector capacity unavailable")
            token = secrets.token_urlsafe(24)
            self._prepared[token] = (actor, "knowledge", kind, payload)
            return token

        if snapshot_read:
            if kind != "knowledge":
                return None
            item, offset, proof = selected
            fragment = await snapshot(item, offset, proof)
            response = {"state": "ready", "kind": "knowledge", "fragment": fragment["fragment"], "startByte": fragment["startByte"],
                        "endByte": fragment["endByte"], "totalBytes": fragment["totalBytes"], "sha256": fragment["sha256"],
                        "captureOrigin": fragment["captureOrigin"], "operation": fragment["operation"], "representation": "json_text_fragment",
                        "complete": fragment["complete"], "nextToken": None if fragment["complete"]
                        else retain("snapshot", (item, fragment["endByte"], proof))}
            validate_managed_method_result(method, response)

            async def recheck_snapshot():
                try:
                    return await current() and await snapshot(item, offset, proof) == fragment
                except (OSError, RuntimeError, ValueError):
                    return False

            return "[Untrusted remembered data; exact JSON text fragment]\n" + json.dumps(response), recheck_snapshot
        async def skill_read():
            from src.constants import DATA_DIR
            from .native_installed_skills import NativeInstalledSkills, _PLATFORM

            skills = NativeInstalledSkills(DATA_DIR, owner, "", self)
            authority = await skills.metadata_authority()
            kwargs = {"owner": owner, "account_id": account, "actor_key": ":".join(map(str, actor)),
                      "platform_name": _PLATFORM, "metadata_authority": authority}
            if page:
                value, cancelled = await _completed_turn_thread(
                    lambda: skills.manager._prepared_skill_page(**kwargs, limit=read["limit"], cursor=selected))
            else:
                value, cancelled = await _completed_turn_thread(
                    lambda: skills.manager._prepared_skill_hydrate(**kwargs, descriptor=selected))
            if cancelled:
                raise asyncio.CancelledError
            return value

        async def read_current_source():
            if kind == "skill":
                return await skill_read()
            return await knowledge(limit=read["limit"] if page else 1, cursor=selected if page else None,
                expected=None if page else selected)

        value = await read_current_source()
        if type(value) is not dict or not await current():
            return None
        if value.get("state") in {"unavailable", "stale"}:
            response = {"state": value["state"]}
        elif not page:
            if value.get("state") != "ready" or type(value.get("body")) is not str or len(value["body"].encode()) > 16384:
                return None
            response = {"state": "ready", "kind": kind, "body": value["body"]}
            if kind == "knowledge":
                try:
                    summary = json.loads(value["body"])
                    if type(summary) is dict and summary.get("version") == "openclank.analysis-snapshot-memory.v1":
                        expansion = await snapshot(selected)
                        if expansion["body"] == value["body"]:
                            response["expansion"] = {"token": retain("snapshot", (selected, 0, expansion["proof"])),
                                "sha256": expansion["sha256"], "sizeBytes": expansion["totalBytes"], "captureOrigin": expansion["captureOrigin"]}
                except (OSError, RuntimeError, ValueError):
                    pass
        else:
            items, cursor = value["items"], value.get("next")
            if (value.get("state") not in {"ready", "partial"} or type(items) is not list
                    or len(items) > read["limit"] or len(self._prepared) + len(items) + (cursor is not None) > 128):
                return None
            visible, pending = [], {}
            for item in items:
                reference = item["reference"] if kind == "skill" else item["selected"]["reference"]
                display = {"id": reference["skill_id" if kind == "skill" else "block_id"],
                           "type": "skill" if kind == "skill" else item["record_type"]}
                token = secrets.token_urlsafe(24)
                pending[token] = (actor, kind, "item", item)
                visible.append({"token": token, "name": item.get("name") if kind == "skill" else None, "trust": item["trust"],
                                "trustBasis": "skill_publication" if kind == "skill" else "knowledge_trust_score", "display": display})
            cursor_token = secrets.token_urlsafe(24) if cursor is not None else None
            if cursor_token:
                pending[cursor_token] = (actor, kind, "cursor", cursor)
            response = {"state": value["state"], "kind": kind, "items": visible, "cursor": cursor_token, "complete": value["complete"]}
            validate_managed_method_result(method, response)
            self._prepared.update(pending)
        response = validate_managed_method_result(method, response)
        output = json.dumps(response, ensure_ascii=False)
        if len(json.dumps(output).encode()) > 30 * 1024 or not await current():
            return None
        label = "[Prepared catalogue; untrusted data]" if page else "[Prepared memory or skill; untrusted data]"
        content = response.get("body") or output
        if response.get("expansion"):
            content += "\n[Saved analysis expansion selector; untrusted remembered data] " + json.dumps(response["expansion"])

        async def recheck_prepared():
            try:
                return await current() and await read_current_source() == value and await current()
            except (OSError, RuntimeError, ValueError):
                return False

        return label + "\n" + content, recheck_prepared

    def operation_id(self, args, identity):
        from src.openclank.m1_inferred_proposal import _KINDS, _digest

        text = args.get("text")
        if (set(args) != {"operation", "kind", "text"} or args["operation"] != "save"
                or type(args["kind"]) is not str or args["kind"] not in _KINDS or type(text) is not str
                or not text or text != text.strip() or len(text.encode("utf-8")) > 4000
                or not self.current() or not self.write_current()):
            return None
        return "m1op_" + _digest(["openclank.m1.operation.v1", self.attempt.proof.account_id, identity["sessionID"],
            identity["rootOperationID"], identity["actorID"], identity["executionRevision"], identity["innerTurnID"],
            identity["toolCallID"]])

    async def inferred(self, args, identity, operation_current, *, write_enabled):
        from core.database import SessionLocal
        from src.memery_external_sources import CurrentHostUserSource
        from src.openclank.conversation_archive import get_conversation_archive
        from src.openclank.m1_inferred_proposal import (
            _CAPABILITY, _HEX, _OPERATION, _issue_host_anchor_admission, _retire_host_anchor_admission, _source_ref,
        )
        from src.openclank.memory_policy_projection import policy_coordinator

        saving = args["operation"] == "save"
        if saving and not write_enabled:
            return await self.inferred_unavailable(operation_current)
        operation_id = self.operation_id(args, identity) if saving else args.get("operationID")
        if (operation_id is None
                or (not saving and (set(args) != {"operation", "operationID"} or type(operation_id) is not str
                                    or not _OPERATION.fullmatch(operation_id)))):
            return await self.inferred_unavailable(operation_current)
        attempt = self.attempt
        state, provider = attempt.lane.state, attempt.lane.provider
        owner, account, chat = attempt.owner, attempt.proof.account_id, attempt.chat
        target = attempt.fence.binding
        scope = {"owner": target.memory_owner, "workspace_id": target.memory_workspace}
        coordinator = policy_coordinator()
        if (coordinator is None or coordinator.projection is not getattr(state, "memory_policy_projection", None)
                or target.source_account_id != account or target.memory_owner != provider._scope(owner).owner
                or target.memory_workspace != provider._workspace_id):
            return await self.inferred_unavailable(operation_current)
        issued = False
        result = {"state": "unavailable"}
        try:
            refs = await asyncio.to_thread(coordinator.checked_refs, owner, account, target.memory_workspace)

            def current():
                return (self.current() and policy_coordinator() is coordinator
                        and coordinator.checked_refs(owner, account, target.memory_workspace) == refs)

            if not current() or not await operation_current():
                return None
            if (not await provider._host_negotiate_native_memory_ops(**scope)
                    or _CAPABILITY not in provider._native_memory_ops_support()):
                return await self.inferred_unavailable(operation_current)
            if not current() or not await operation_current():
                return None
            base = {"version": 1, **scope, "account_id": account, "policy_projection": refs, "request_key": operation_id}
            if saving:
                from src.openclank.conversation_archive import ConversationArchive

                archive = get_conversation_archive()
                if type(archive) is not ConversationArchive:
                    return None
                verifier = CurrentHostUserSource(owner=owner, auth_manager=state.auth_manager, session_factory=SessionLocal,
                    archive=archive, workspace_repository=getattr(state, "files_policy_repository", None),
                    policy_store=STORE, guarded_preparation=provider._guarded_preparation)
                source_args = {"identity": identity, "account": account, "chat": chat,
                               "authority_workspace": self.workspace_id}
                source = await asyncio.to_thread(_source_ref, **source_args)

                def before_issue():
                    nonlocal issued
                    capture = STORE.capture_eligibility(owner, read_privilege=True, write_privilege=True,
                        incognito=False, no_memory=False, compare_mode=False)
                    safe = (current() and self.write_current() and capture.get("capture_allowed") is True
                        and _source_ref(**source_args) == source
                        and verifier.verify_feedback_origin(source).get("state") == "available")
                    if safe:
                        issued = True
                    return safe

                body = {**base, "items": [{"kind": args["kind"], "text": args["text"], "source": {
                    "kind": "host_user_body_anchor", "reference": asdict(source), "coverage": "host_user_body_anchor_only",
                }}]}
                if not await operation_current():
                    return None
                admission = _issue_host_anchor_admission(provider, body, before_issue)
                try:
                    raw = await provider._host_preextracted_host_anchor_stage(admission)
                finally:
                    _retire_host_anchor_admission(admission)
                if not current() or not await operation_current():
                    return None
                items = raw.get("items")
                if type(items) is not list or len(items) != 1:
                    raise ValueError("Unknown memory proposal outcome")
                item = items[0]
                result = {"state": {"staged": "pending", "duplicate": "duplicate", "conflict": "conflict"}[item["state"]],
                          "operationID": operation_id, "candidateID": item["candidate_id"]}
                if item["state"] == "conflict":
                    result["conflictID"] = item["conflict_id"]
            else:
                raw = await provider._host_preextracted_host_anchor_status(base)
                if not current() or not await operation_current():
                    return None
                state_name = raw.get("state")
                if state_name in {"terminal", "unknown"}:
                    result = {"state": state_name, "operationID": operation_id}
                elif state_name == "committed":
                    item = raw["result"]["items"][0]
                    if item["state"] not in {"staged", "duplicate", "conflict"} or not _HEX.fullmatch(raw["body_sha256"]):
                        return None
                    result = {"state": "committed", "operationID": operation_id, "bodySHA256": raw["body_sha256"],
                              "candidateID": item["candidate_id"], "disposition": item["state"]}
                    if item["state"] == "conflict":
                        result["conflictID"] = item["conflict_id"]
        except (AttributeError, KeyError, ValueError, RuntimeError, TypeError, OSError):
            if issued:
                result = {"state": "outcome_unknown", "operationID": operation_id}

        async def recheck():
            return self.current() and await operation_current()

        return json.dumps(result), recheck

    async def manage(self, args, identity, operation_current, *, write_enabled):
        if set(args) != {"operation", "management"} or not self.current():
            return None
        from routes.prefs_routes import _load_for_user
        from src import ai_interaction
        from src.memory_gate import memory_mode, write_allowed
        from src.openclank.managed_memery import _guidance, _reply
        from src.openclank.managed_protocol import ManagedMethodValidationError, validate_managed_method_request

        try:
            request = await asyncio.to_thread(validate_managed_method_request, "_openclank/session/v1/memory/manage", {
                "identity": {key: value for key, value in identity.items() if key in {
                    "sessionID", "rootOperationID", "actorID", "executionRevision", "innerTurnID",
                }},
                "toolCallID": identity["toolCallID"], "messageID": identity["messageID"], "arguments": args["management"],
            })
            arguments = request["arguments"]
        except (KeyError, ValueError, TypeError, ManagedMethodValidationError):
            return None
        attempt = self.attempt
        owner, provider = attempt.owner, attempt.lane.provider
        action = arguments["action"]
        prefs = _load_for_user(owner) or {}
        if prefs.get("memory_enabled") is False or memory_mode(prefs) == "off":
            return None

        async def current():
            return self.current() and await operation_current() and self.current()

        if not await current():
            return None
        if action not in {"list", "search", "guidance_context"} and (not write_enabled or not self.write_current()):
            result = _reply("rejected", "Memory writing is disabled.")
        elif action in {"guidance_context", "propose_guidance"}:
            if not owner_preferences(owner)["memery_agent_search_enabled"]:
                return None
            loop = asyncio.get_running_loop()

            def still_current():
                async def ready():
                    return (await current() and owner_preferences(owner)["memery_agent_search_enabled"]
                            and (action != "propose_guidance" or self.write_current()))

                proof = asyncio.run_coroutine_threadsafe(ready(), loop)
                try:
                    return proof.result(timeout=5) is True
                finally:
                    proof.cancel()

            work = asyncio.create_task(asyncio.to_thread(_guidance, provider, owner, attempt.proof.account_id,
                attempt.fence.binding.memory_workspace, attempt.root, arguments, still_current))
            try:
                result = await asyncio.shield(work)
            except asyncio.CancelledError:
                await work
                raise
        elif action in {"list", "search"}:
            if ai_interaction._memory_provider is not provider:
                return None
            value = await ai_interaction.do_manage_memory(action, session_id=attempt.chat, owner=owner, management_args=arguments)
            result = _reply("rejected" if "error" in value else "complete", json.dumps(value, ensure_ascii=False))
        else:
            allowed, reason = write_allowed(prefs) if action in {"edit", "resolve", "delete"} else (True, None)
            result = _reply("review_required", "Use the Memery review surface for this guarded mutation. Use save for an inferred proposal.") if allowed else _reply("rejected", reason)
        output = result["text"]
        if len(json.dumps(output).encode("utf-8")) > 30 * 1024 or not await current():
            return None
        return output, current

    async def search(self, args, identity):
        query = args.get("query")
        limit = args.get("limit", 10)
        memory_type = args.get("type")
        if (args.keys() - {"operation", "query", "limit", "type"} or args.get("operation", "search") != "search"
                or type(query) is not str or not 1 <= len(query.encode("utf-8")) <= 8192
                or type(limit) is not int or not 1 <= limit <= 100 or not self.current()
                or ("type" in args and (type(memory_type) is not str or len(memory_type) > 64))
                or not owner_preferences(self.attempt.owner)["memery_agent_search_enabled"]):
            return None
        attempt = self.attempt
        target = attempt.fence.binding
        provider = attempt.lane.provider
        if (target.source_account_id != attempt.proof.account_id or target.memory_owner != provider._scope(attempt.owner).owner
                or target.memory_workspace != provider._workspace_id):
            return None
        scope = {"owner": target.memory_owner, "workspace_id": target.memory_workspace}
        result, refs = await provider._host_qualified_search(**scope, query=query, limit=limit)
        if len(refs) != len(result["results"]):
            return None
        if memory_type:
            canonical_types = {"persona": "pinned", "episodic": "snapshot", "instruction": "learning",
                               "fact": "free", "fabric": "progress", "wiki": "reference"}
            matching = [(hit, ref) for hit, ref in zip(result["results"], refs, strict=True)
                if canonical_types.get(hit.get("record", {}).get("kind", "episodic"), "free") == memory_type]
            if matching:
                floor = matching[0][0].get("score", 0) * 0.15
                matching = [matching[0], *(item for item in matching[1:] if item[0].get("score", 0) >= floor)]
            result = {"results": [hit for hit, _ in matching], "total": len(matching)}
            refs = [ref for _, ref in matching]
        selected = []
        for hit, ref in zip(result["results"], refs, strict=True):
            record = hit.get("record") if type(hit) is dict else None
            if ref is None or type(record) is not dict or type(record.get("id")) is not str:
                return None
            selected.append((record["id"], ref))
        invocation = RecallInvocation(identity["sessionID"], identity["rootOperationID"], identity["actorID"],
            identity["executionRevision"], identity["innerTurnID"], secrets.token_urlsafe(24))

        async def recheck():
            deadline = asyncio.get_running_loop().time() + 0.2
            if not self.current() or not owner_preferences(attempt.owner)["memery_agent_search_enabled"]:
                return False
            for start in range(0, len(selected), 3):
                if not await provider._s07_revalidate_candidates(**scope, invocation=invocation,
                        selected=tuple(selected[start:start + 3]), deadline=deadline):
                    return False
            return self.current() and owner_preferences(attempt.owner)["memery_agent_search_enabled"]

        from src.ai_interaction import _resolve_handler_label

        label = await _resolve_handler_label(attempt.owner, provider=provider)
        output, _ = format_qualified_search(result, label)
        if len(json.dumps(output).encode("utf-8")) > 30 * 1024 or not await recheck():
            return None
        return output, recheck


class LegacyNativeMemoryTool:
    """Use the existing owner-scoped memory provider under a live foreground admission."""

    def __init__(self, proof, *, owner, chat, root, workspace_id, enabled, write_current):
        from core.models import get_session_manager_instance
        from src.openclank.native_chat_memory import native_recall_store

        self.proof, self.owner, self.chat, self.root = proof, owner, chat, root
        self.workspace_id, self.enabled, self.write_current = workspace_id, enabled, write_current
        self.manager = get_session_manager_instance()
        self.state = getattr(self.manager, "lifecycle_context", None)
        self.provider = native_recall_store(self.state)

    def current(self):
        from core.models import get_session_manager_instance
        from src import ai_interaction
        from src.openclank.foreground_admission import NativeForegroundProof
        from src.openclank.native_chat_memory import native_recall_store

        if (not self.enabled or type(self.proof) is not NativeForegroundProof or not self.proof.current(self.owner, self.chat, self.root)
                or self.manager is not get_session_manager_instance() or self.manager.lifecycle_context is not self.state
                or self.provider is None or self.provider is not native_recall_store(self.state)
                or self.provider is not ai_interaction._memory_provider or self.state.auth_manager is not self.proof._auth):
            return False
        session = self.manager.get_session(self.chat)
        return (session is not None and session.owner == self.owner and not session.incognito and not getattr(session, "archived", False)
                and (session.workspace_id or "") == (self.workspace_id or "")
                and self.proof._auth.get_privileges(self.owner).get("can_manage_memory") is True
                and STORE.read_eligibility(self.owner, read_privilege=True, write_privilege=True,
                    incognito=False, no_memory=False, compare_mode=False).get("read_allowed") is True)

    def operation_id(self, args, identity):
        # Source-anchored inferred proposals require the guarded store.
        return None

    async def execute(self, args, identity, operation_current, *, write_allowed):
        from src import ai_interaction
        from src.openclank.managed_memery import _perform, _reply
        from src.openclank.managed_protocol import validate_managed_method_request
        from src.openclank.chat_routing import resolve_chat_route
        from src.openclank.operation_journal import OperationJournalStore

        if identity.get("rootOperationID") != self.root or identity.get("actorID") != "main":
            return None
        action = args.get("operation", "search")
        management = args.get("management")
        managed_action = management.get("action") if isinstance(management, dict) else None
        writing = action == "manage" and managed_action not in {"list", "search", "guidance_context"}

        async def current():
            return (self.current() and await operation_current() and self.current()
                    and (not writing or (write_allowed and self.write_current()))
                    and (action != "search" and managed_action not in {"search", "guidance_context", "propose_guidance"}
                         or owner_preferences(self.owner)["memery_agent_search_enabled"]))

        if not await current():
            return None
        if action == "search":
            query, limit, kind = args.get("query"), args.get("limit", 10), args.get("type")
            if (set(args) - {"operation", "query", "limit", "type"} or type(query) is not str or not query.strip()
                    or len(query.encode()) > 8192 or type(limit) is not int or not 1 <= limit <= 100
                    or ("type" in args and (type(kind) is not str or len(kind) > 64))):
                return None
            hits = await self.provider.recall(query, owner=self.owner, top_k=limit)
            kinds = {"persona": "pinned", "episodic": "snapshot", "instruction": "learning",
                     "fact": "free", "fabric": "progress", "wiki": "reference"}
            rows = [{"record": {"id": h.memory.id, "content": h.memory.text, "kind": h.memory.kind,
                                "source": h.memory.source}, "score": h.score}
                    for h in hits[:limit] if h.memory.owner == self.owner and (not kind or kinds.get(h.memory.kind, "free") == kind)]
            label = await ai_interaction._resolve_handler_label(self.owner, provider=self.provider)
            output, _ = format_qualified_search({"results": rows, "total": len(rows)}, label)
        elif action == "manage" and set(args) == {"operation", "management"}:
            request = validate_managed_method_request("_openclank/session/v1/memory/manage", {
                "identity": {k: identity[k] for k in ("sessionID", "rootOperationID", "actorID", "executionRevision", "innerTurnID")},
                "toolCallID": identity["toolCallID"], "messageID": identity["messageID"], "arguments": management})
            arguments = request["arguments"]
            if managed_action in {"guidance_context", "propose_guidance"}:
                from src.openclank.managed_memery import _guidance

                workspace = getattr(self.provider, "_workspace_id", None)
                loop = asyncio.get_running_loop()
                def still_current():
                    pending = asyncio.run_coroutine_threadsafe(current(), loop)
                    try:
                        return pending.result(timeout=5) is True
                    finally:
                        pending.cancel()
                work = asyncio.create_task(asyncio.to_thread(_guidance, self.provider, self.owner, self.proof.account_id,
                    workspace, self.root, arguments, still_current))
                try:
                    result = await asyncio.shield(work)
                except asyncio.CancelledError:
                    await work
                    raise
            else:
                session = self.manager.get_session(self.chat)
                route = resolve_chat_route(owner=self.owner, endpoint_id=session.endpoint_id, model_id=session.model,
                    model_route_id=session.provider_model_route_id)
                async def perform():
                    if not await current():
                        return {"error": "Memery authority changed."}
                    return await ai_interaction.do_manage_memory(managed_action, session_id=self.chat, owner=self.owner,
                        management_args=arguments)
                result = await _perform(OperationJournalStore(), identity=identity, account=self.proof.account_id,
                    chat=self.chat, owner=self.owner, model_route=route, arguments=arguments, current=current, execute=perform)
            output = result["text"]
        else:
            output = _reply("unavailable", "This memory operation requires a guarded memory store.")["text"]
        if len(json.dumps(output).encode()) > 30 * 1024 or not await current():
            return None
        return output, current

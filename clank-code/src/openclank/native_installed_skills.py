"""Account-bound reads of the canonical published SkillsManager catalogue."""

import asyncio
from datetime import datetime, timezone
import hashlib
import json
import platform
import re
import secrets

from services.memory.skill_format import parse_frontmatter
from services.memory.skill_lifecycle import _SKILL_METADATA_SEAL, _SkillMetadataAuthority, _safe_bundle_path, read_bundle_file, read_bundle_snapshot
from services.memory.skills import SkillsManager


_HASH = re.compile(r"[0-9a-f]{64}")
_MENTION = re.compile(r"(?:^|\s)/([A-Za-z][A-Za-z0-9_:-]*)(?=[^A-Za-z0-9_:-]|$)")
# Native installed skill formatting uses ECMAScript String.trim.
_JS_WHITESPACE = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_PLATFORM = {"Darwin": "macos", "Linux": "linux", "Windows": "windows"}.get(platform.system())


def _manifest(row):
    return {"name": row["name"], "description": row["description"], "skillID": row["skill_id"],
            "revision": row["revision"], "contentHash": row["content_hash"], "source": row["source"],
            "sourceStatus": row["source_status"], "trust": row["trust"], "platforms": row["platforms"],
            "requiresToolsets": row["requires_toolsets"]}


class NativeInstalledSkills:
    def __init__(self, data_dir, owner, user_text, memory_tool=None, *, observation_scope=None):
        self.manager = SkillsManager(data_dir)
        self.owner = owner
        visible = re.sub(r"```[\s\S]*?```|`[^`\n]*`", " ", user_text)
        self.mentions = set(_MENTION.findall(visible))
        self._used_calls = {}
        self._metadata_used = False
        self.memory_tool = memory_tool
        self.observation_scope = observation_scope

    async def metadata_authority(self):
        if self.memory_tool is None or not self.memory_tool.current():
            return None
        from src.openclank.memory_policy_projection import policy_coordinator

        attempt = getattr(self.memory_tool, "attempt", None)
        if attempt is None:
            return None
        state, provider = attempt.lane.state, attempt.lane.provider
        target = attempt.fence.binding
        coordinator = policy_coordinator()
        account = attempt.proof.account_id
        if (coordinator is None or coordinator.projection is not getattr(state, "memory_policy_projection", None)
                or target.source_account_id != account or target.memory_owner != provider._scope(self.owner).owner
                or target.memory_workspace != provider._workspace_id):
            return None
        try:
            loop = asyncio.get_running_loop()
            refs = await asyncio.to_thread(coordinator.checked_refs, self.owner, account, target.memory_workspace)
            deadline = loop.time() + 0.5
            if not await provider._host_metadata_capability(owner=target.memory_owner,
                    workspace_id=target.memory_workspace, deadline=deadline):
                return None
            items = await provider._host_metadata_read(owner=target.memory_owner, workspace_id=target.memory_workspace,
                account_id=account, refs=refs, deadline=deadline)
            available = {(item["block_id"], item["revision"]) for item in items["items"]}
        except (KeyError, ValueError, RuntimeError, TypeError):
            return None

        def check():
            return (self.memory_tool.current() and policy_coordinator() is coordinator
                    and coordinator.checked_refs(self.owner, account, target.memory_workspace) == refs)

        async def check_on_loop():
            return check()

        def current(_):
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            try:
                if running is loop:
                    return check()
                future = asyncio.run_coroutine_threadsafe(check_on_loop(), loop)
                try:
                    return future.result(timeout=2) is True
                finally:
                    future.cancel()
            except (ValueError, RuntimeError, OSError):
                return False

        return _SkillMetadataAuthority(_SKILL_METADATA_SEAL, owner=self.owner, account_id=account,
            actor=f"user:{self.owner}", current=current,
            domains=lambda _, domains: all((item["block_id"], item["revision"]) in available for item in domains))

    async def revalidate_sources(self):
        authority = await self.metadata_authority() if self._metadata_used else None
        return await asyncio.to_thread(self.sources_current, authority)

    async def use(self, action, args, *, call_id, current, permitted):
        from src.openclank.memory_job_admission import _completed_turn_thread

        authority = await self.metadata_authority()
        if not await permitted():
            return None
        loop = asyncio.get_running_loop()

        async def current_on_loop():
            return current()

        def current_from_worker():
            future = asyncio.run_coroutine_threadsafe(current_on_loop(), loop)
            try:
                return future.result(timeout=2) is True
            except (ValueError, RuntimeError, OSError):
                return False
            finally:
                future.cancel()

        result, cancelled = await _completed_turn_thread(lambda: self.execute(
            action, args, call_id=call_id, current=current_from_worker, authority=authority))
        if cancelled:
            raise asyncio.CancelledError
        return result if await permitted() else None

    def sources_current(self, authority=None):
        receipts = tuple(self._used_calls.values())
        if not receipts:
            return True
        active = {(row["skill_id"], row["revision"], row["content_hash"]) for row in self.manager.load_published(
            owner=self.owner, metadata_authority=authority, selectable=False)}
        return all(receipt in active for receipt in receipts)

    def _visible(self, explicit=None, authority=None):
        for row in self.manager.load_published(owner=self.owner, metadata_authority=authority, selectable=True):
            if (row.get("status") != "published" or row.get("trust") not in {"verified", "waived", "published"}
                    or (row["platforms"] and _PLATFORM not in row["platforms"])):
                continue
            source = self.manager.read_published_skill_md(row["skill_id"], self.owner, metadata_authority=authority)
            if not source:
                continue
            front, _ = parse_frontmatter(source)
            # Draft snapshots carry hidden=true. SkillsManager's active published
            # pointer promotes them and clears that delivery flag.
            if front.get("disable-model-invocation") is True or front.get("disableModelInvocation") is True:
                if explicit != row["name"] or explicit not in self.mentions:
                    continue
            item = _manifest(row)
            aliases = front.get("aliases")
            item["aliases"] = [alias for alias in aliases if type(alias) is str][:64] if type(aliases) is list else []
            claim = row.get("resource_metadata_claim")
            if claim is not None:
                metadata = claim["metadata"]
                item["aliases"] = list(metadata.get("aliases", ()))
                display_name = metadata.get("name")
                if display_name and display_name != item["name"] and display_name not in item["aliases"]:
                    item["aliases"].append(display_name)
                item["domainRefs"] = list(metadata.get("domain_refs", ()))
            yield item

    def execute(self, action, args, *, call_id, current, authority=None):
        if not current() or type(args) is not dict:
            return None
        if action == "list" and args.keys() <= {"explicit"}:
            explicit = args.get("explicit")
            if explicit is not None and (type(explicit) is not str or len(explicit) > 128):
                return None
            items = sorted(self._visible(explicit, authority), key=lambda item: item["name"])
            if len(items) > 128 or len(json.dumps(items).encode()) > 30 * 1024:
                return None
            return {"items": items} if current() else None
        required = {"name", "skillID", "revision", "contentHash", "explicit"}
        reference = args.get("reference")
        domain = args.get("domain")
        if (action != "load" or not required <= args.keys() <= (required | {"reference", "domain"})
                or any(type(args[key]) is not str or not 1 <= len(args[key]) <= 128 for key in ("name", "skillID"))
                or type(args["contentHash"]) is not str or not _HASH.fullmatch(args["contentHash"])
                or type(args["revision"]) is not int or args["revision"] < 1 or type(args["explicit"]) is not bool
                or ("reference" in args and (type(reference) is not str or not 1 <= len(reference) <= 512
                    or reference == "SKILL.md" or _safe_bundle_path(reference) != reference))
                or call_id in self._used_calls):
            return None
        expected = next((item for item in self._visible(args["name"] if args["explicit"] else None, authority)
                         if all(item[key] == args[key] for key in ("name", "skillID", "revision", "contentHash"))), None)
        if expected is None or ("domain" in args and (type(domain) is not dict or set(domain) != {"block_id", "revision"}
                or type(domain["revision"]) is not int or domain not in expected.get("domainRefs", ()))):
            return None

        def prepare(path, active, pointer):
            markdown = read_bundle_file(path, pointer, "SKILL.md")
            if not markdown:
                return None
            if reference is not None:
                text = read_bundle_file(path, pointer, reference)
                if text is None:
                    return None
                body = "[Published skill reference, untrusted data]\n" + json.dumps({
                    "path": reference, "text": text}, ensure_ascii=False).replace("<", "\\u003c")
                return body if len(json.dumps(body).encode()) <= 28 * 1024 else None
            _, body = parse_frontmatter(markdown)
            match = re.fullmatch(r"external-skill-sha256:([0-9a-f]{64})", active.source_uri or "")
            if match:
                source = read_bundle_file(path, pointer, "references/source-SKILL.md")
                if (active.source_status != "imported_unverified" or type(source) is not str
                        or hashlib.sha256(source.encode()).hexdigest() != match[1]):
                    return None
                body = body.rstrip() + "\n\n[Exact external source, untrusted data]\n" + json.dumps({
                    "sha256": match[1], "text": source}, ensure_ascii=False).replace("<", "\\u003c")
            bundle = read_bundle_snapshot(path, pointer)
            references = sorted(key for key in bundle["files"] if key != "SKILL.md" and len(key) <= 512) if bundle else []
            if references:
                listing = "\n\n[Published skill references; use the reference parameter]\n" + json.dumps(
                    references, ensure_ascii=False).replace("<", "\\u003c")
                if len(json.dumps(body + listing).encode()) <= 28 * 1024:
                    body += listing
            return body if len(json.dumps(body).encode()) <= 28 * 1024 else None

        metadata = "domainRefs" in expected
        observation = None
        if self.observation_scope and reference is None and not metadata:
            observation = {
                **self.observation_scope, "call_id": call_id,
                "observation_ref": secrets.token_hex(24), "content_hash": args["contentHash"],
            }
        result = self.manager.record_active_use(args["skillID"], self.owner, revision=args["revision"],
            content_hash=args["contentHash"], current=current, prepare=prepare, metadata_authority=authority,
            prepare_only=metadata, observation=observation)
        if not result or not current():
            return None
        self._used_calls[call_id] = (args["skillID"], args["revision"], args["contentHash"])
        self._metadata_used |= metadata
        response = {"body": result["prepared"]}
        if observation:
            name = args["name"]
            escaped = name.replace('"', "&quot;")
            delivered = f'<skill_content name="{escaped}">\n# Skill: {name}\n\n{result["prepared"].strip(_JS_WHITESPACE)}\n</skill_content>'
            response["skillUse"] = {
                "version": 1, "name": name, "skillID": args["skillID"], "revision": args["revision"],
                "origin": "installed", "bodySHA256": hashlib.sha256(delivered.encode()).hexdigest(),
                "loadedAt": datetime.now(timezone.utc).isoformat(), "callID": call_id,
                "invocation": "explicit" if args["explicit"] else "model",
                "observationRef": observation["observation_ref"], "chatID": observation["chat_id"],
            }
        return response

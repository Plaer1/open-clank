"""One admitted workflow artifact set over the existing plan and Files owners.

The caller owns live actor/root, privacy, workspace and account admission. The
callbacks below are private Host guards, never model- or client-issued grants.
"""
from __future__ import annotations

import hashlib
import os
from collections.abc import Mapping

from src.openclank.files_host_provider import _origin
from src.openclank.transcript_projection import get_mimo_state
from src.openclank.workflow_file_access import (workflow_create, workflow_create_status,
    resolve_workflow_member, workflow_replace, workflow_status, workflow_read, qualified_workflow_object_tag)
from src.plan_approval import (bind_artifact_association, bind_artifact_member,
    reserve_artifact_set, join_artifact_association, workflow_member_path, record_metaplan_create, record_member_create, pending_artifact_write,
    create_initial_workflow_draft, transition_workflow_plan)
from src.plan_files import metaplan_relpath, plan_documents, refresh_plan_document


async def apply_decision(*, request, operation, identity, supervisor):
    """Append through the existing ledger CAS and operation settlement."""
    from src.openclank.workflow_decisions import append, task_page

    args = {**request, "role": "ledger", "name": None}
    if operation != "write":
        return await _apply_member(**args, settle_original=operation == "status")
    context = args["context"]
    chat = args["chat_id"]
    operation_id = args["operation_id"]
    plan = get_mimo_state(chat, owner=context.owner_username).get("plan_state") or {}
    expected = (plan.get("revision"), plan.get("digest"), plan.get("status"))
    ledger = (plan.get("artifact_association") or {}).get("members", {}).get("ledger")
    if not isinstance(ledger, dict) or not args["expected_revision"]:
        return {"state": "unavailable", "operationID": operation_id, "reason": "No bound writable ledger"}
    pending = ledger.get("pending_write")
    if isinstance(pending, dict):
        original = pending["operation_id"]
        settled = await _apply_member(**{**args, "operation_id": original, "text": None, "status": True}, settle_original=True)
        return {**settled, "reason": "Reconcile the original ledger operation"}
    found = await _apply_member(**{**args, "text": None, "read": True, "expected_plan": expected})
    if found.get("state") != "found":
        return {"state": "unavailable", "operationID": operation_id, "reason": "Ledger read unavailable"}
    if found["revision"] != args["expected_revision"]:
        return {"state": "conflict", "operationID": operation_id}
    tasks, coverage = await task_page(supervisor, owner=context.owner_username, chat=chat,
                                      engine_session=identity["sessionID"], current=args["current_sync"])
    try:
        changed = append(found["text"], payload=args["text"], plan=plan, context=context, chat=chat,
                         identity=identity, operation=operation_id, tasks=tasks, coverage=coverage)
    except (ValueError, UnicodeError, RecursionError) as exc:
        return {"state": "unavailable", "operationID": operation_id, "reason": str(exc)}
    if changed == found["text"]:
        return {"state": "complete", "operationID": operation_id, "revision": found["revision"], "resourceRef": found["resourceRef"]}

    def current_sync():
        latest = get_mimo_state(chat, owner=context.owner_username).get("plan_state") or {}
        return ((latest.get("revision"), latest.get("digest"), latest.get("status")) == expected
                and latest.get("workflow_assignments") == plan.get("workflow_assignments")
                and args["current_sync"]() is True)

    return await _apply_member(**{**args, "text": changed, "expected_plan": expected, "current_sync": current_sync})


async def apply(**request):
    """A root plan save completes only after its linked Files members are bound."""
    if (request['role'] != 'metaplan' or request.get('initial_plan_allowed') is not True
            or request.get('read') or request['status']):
        result = await _apply_member(**request)
        if request['role'] == 'metaplan' and request['status'] and result.get('state') == 'complete':
            plan = get_mimo_state(request['chat_id'], owner=request['context'].owner_username).get('plan_state') or {}
            if plan.get('plan_files_pending'):
                return {**result, 'state': 'partial'}
        return result

    if not request['current_sync']() or not await request['current']():
        return {'state': 'unavailable', 'operationID': request['operation_id']}
    text = request['text']
    if isinstance(text, str):
        # A read/edit/write client can send the rendered file back. Regenerate
        # the host-owned navigation footer without recursively including it.
        import re
        footer = re.search(r"\n\n## Plan files\n\n(?:- \[.*?\]\([a-z0-9-]+/[a-z0-9-]+\.md\)\n)+\n"
                           r"\[Workspace notes\]\(\.\./robonotes/[a-z0-9-]+/00-index\.md\)\s*\Z", text)
        if footer:
            text = text[:footer.start()]
            request = {**request, 'text': text}
    if not isinstance(text, str) or not text.strip() or len(text) > 8192:
        return {'state': 'unavailable', 'operationID': request['operation_id']}
    def plan_state():
        return get_mimo_state(request['chat_id'], owner=request['context'].owner_username).get('plan_state') or {}
    before = plan_state()
    association = before.get('artifact_association') or {}
    meta = (association.get('members') or {}).get('metaplan') or {}
    intent = (before.get('artifact_set') or {}).get('metaplan_create') or {}
    path = meta.get('relative_path') or intent.get('relative_path') or before.get('artifact_relpath')
    if not path:
        path = metaplan_relpath(text)
        provider = request['facade']._providers.get('host')
        if provider is None:
            return {'state':'unavailable', 'operationID':request['operation_id']}
        target = os.path.join(request['workspace_root'], *path.split('/'))
        try:
            await provider.stat(request['context'], origin_id=_origin(target))
        except Exception:
            # Create-only Files admission decides whether this path is actually available.
            pass
        else:
            topic = os.path.basename(path)[:-3]
            suffix = hashlib.sha256((request['chat_id'] + '/' + str(before.get('revision', 0))).encode()).hexdigest()[:12]
            path = '.clanker/futures/' + topic[:47].rstrip('-') + '-' + suffix + '.md'
    documents = plan_documents(text, path)
    master = await _apply_member(**request, file_text=documents.pop(('metaplan', None)), initial_path=path, prepare_parent=True)
    if master.get('state') != 'complete':
        return master
    plan = plan_state()
    expected = (plan.get('revision'), plan.get('digest'), plan.get('status'))
    if plan.get('plan') != text.strip() or not await request['current']():
        return {'state': 'partial', 'operationID': request['operation_id']}
    for (role, name), content in documents.items():
        key = role if name is None else role + ':' + name
        child_id = 'workflowop_' + hashlib.sha256((request['operation_id'] + '/' + key).encode()).hexdigest()
        child = {**request, 'role': role, 'name': name, 'operation_id': child_id, 'writer_identity': None,
                 'initial_plan_allowed': False, 'expected_plan': expected, 'expected_revision': None}
        members = (plan_state().get('artifact_association') or {}).get('members') or {}
        if key in members:
            observed = await _apply_member(**{**child, 'read': True, 'text': None})
            if (observed.get('state') != 'found' or (not members[key].get('pending_write')
                    and observed['revision'] != members[key].get('revision'))):
                return {'state': 'partial', 'operationID': request['operation_id']}
            refreshed = refresh_plan_document(observed['text'], content)
            if refreshed == observed['text'] and not members[key].get('pending_write'):
                continue
            content = refreshed
            child['expected_revision'] = observed['revision']
        result = await _apply_member(**{**child, 'text': content}, prepare_parent=True)
        if result.get('state') != 'complete':
            return {'state': 'partial', 'operationID': request['operation_id']}
    latest = plan_state()
    if expected != (latest.get('revision'), latest.get('digest'), latest.get('status')) or not await request['current']():
        return {'state': 'partial', 'operationID': request['operation_id']}
    if latest.get('plan_files_pending'):
        from src.openclank.transcript_projection import mutate_plan_state
        def finish(stored):
            if stored != latest:
                raise ValueError("Workspace plan files changed while finalizing")
            stored.pop('plan_files_pending', None)
            return stored
        mutate_plan_state(request['chat_id'], request['context'].owner_username, finish,
                          current_authority=request['current_sync'])
    return master


async def _apply_member(*, facade, context, chat_id: str, workspace_root: str, subject: Mapping,
                role: str, name: str | None, operation_id: str, text: str | None,
                expected_revision: Mapping | None, status: bool, current, current_sync, history_identity, writer_session_id: str, client_factory, history_root_id: str, history_root_path: str, task_ref=None, read: bool = False, initial_plan_allowed: bool = False, writer_identity=None, expected_plan=None, file_text=None, initial_path=None, prepare_parent=False, settle_original=False):
    """Execute an already authenticated invocation or query its original status.

    `current_sync` is the exact Host account/turn/plan transaction fence;
    `current` additionally rechecks the Native writer invocation and Files root.
    They must be current per call, not recovered historical credentials.
    """
    unavailable = {'state':'unavailable'} if read else {'state':'unavailable','operationID':operation_id}
    if (not all(callable(fn) for fn in (current,current_sync,history_identity,client_factory))
            or current_sync() is not True or await current() is not True): return unavailable
    plan = get_mimo_state(chat_id,owner=context.owner_username).get('plan_state')
    if expected_plan is not None and ((plan or {}).get('revision', 0), (plan or {}).get('digest'), (plan or {}).get('status')) != expected_plan:
        return unavailable
    if plan is None and initial_plan_allowed is True and role == 'metaplan' and not status and not read and expected_revision is None:
        if not isinstance(text,str) or not text.strip() or len(text)>8192 or await current() is not True or current_sync() is not True:
            return unavailable
        # The existing plan owner performs a create-only CAS; no approval is granted.
        plan = create_initial_workflow_draft(chat_id,context.owner_username,text,current_authority=current_sync)
        if await current() is not True or current_sync() is not True: return unavailable
    if (isinstance(plan, dict) and initial_plan_allowed and role == 'metaplan' and not status and not read
            and not plan.get('artifact_association') and not plan.get('artifact_set') and expected_revision is None
            and (plan.get('status') == 'cleared' or plan.get('plan') != text.strip())):
        from src.plan_approval import save_plan_draft
        plan = save_plan_draft(chat_id, context.owner_username, text, current_authority=current_sync,
            expected_revision=plan['revision'], expected_digest=plan['digest'], expected_status=plan['status'])
    if not isinstance(plan,dict) or plan.get('status') == 'cleared': return unavailable
    revision,digest = plan.get('revision'),plan.get('digest')
    if type(revision) is not int or revision < 1 or not isinstance(digest,str): return unavailable
    async def guard():
        if current_sync() is not True or await current() is not True: return False
        latest = get_mimo_state(chat_id,owner=context.owner_username).get('plan_state')
        return (isinstance(latest,dict) and latest.get('status') != 'cleared' and latest.get('revision') == revision
                and latest.get('digest') == digest and current_sync() is True)
    if not await guard(): return unavailable
    pre_reserved=False
    if role == 'metaplan' and not status and not read and isinstance(text,str) and text.strip()!=str(plan.get('plan') or '').strip():
        if initial_plan_allowed is not True or expected_revision is None or len(text)>8192: return unavailable
        old_assoc=plan.get('artifact_association');old_set=plan.get('artifact_set')
        if (not isinstance(old_assoc, dict) or old_assoc.get('account_id') != context.owner_subject_id
                or old_assoc.get('workspace_id') != context.workspace_id):
            return unavailable
        old_members=old_assoc.get('members') if isinstance(old_assoc,dict) else None
        intents=old_assoc.get('create_intents') if isinstance(old_assoc,dict) else None
        if not isinstance(old_members,dict) or not isinstance(old_set,dict) or not isinstance(old_members.get('metaplan'),dict): return unavailable
        if intents is not None and not isinstance(intents,dict): return unavailable
        for key,intent in (intents or {}).items():
            if key not in old_members:
                return {'state':'unknown','operationID':intent.get('operation_id',operation_id)} if isinstance(intent,dict) else unavailable
        for member in old_members.values():
            if not isinstance(member,dict): return unavailable
            pending=member.get('pending_write')
            if pending is not None:
                return {'state':'unknown','operationID':pending.get('operation_id',operation_id)} if isinstance(pending,dict) else unavailable
        meta_path=old_members['metaplan'].get('relative_path')
        checked={}
        for key,member in old_members.items():
            try:
                if key != (member.get('role') if member.get('name') is None else member.get('role')+':'+member.get('name')) or member.get('relative_path')!=workflow_member_path(meta_path,member.get('role'),member.get('name')):
                    return unavailable
                observed=await resolve_workflow_member(facade,context,workspace_root=workspace_root,member=member,history_identity=history_identity,current=guard)
                if member.get('revision') != observed.get('revision'):
                    if member.get('role') not in {'slice', 'ledger', 'concern'}:
                        return unavailable
                    path = os.path.join(workspace_root, *member['relative_path'].split('/'))
                    tag = await qualified_workflow_object_tag(context, path=path, expected_revision=observed['revision'],
                        workspace_root=workspace_root, chat_id=chat_id, history_root_id=history_root_id,
                        history_root_path=history_root_path, current=guard)
                    if not tag or tag != member.get('object_tag'):
                        return unavailable
                    member = {**member, 'revision': observed['revision']}
                if key=='metaplan' and observed.get('revision')!=expected_revision: return {'state':'conflict','operationID':operation_id}
                checked[key]=member
            except Exception:return unavailable
        if not await guard() or current_sync() is not True: return unavailable
        plan=transition_workflow_plan(chat_id,context.owner_username,expected_plan=plan,text=text,operation_id=operation_id,
            verified_members=checked,writer_authority=current_sync,current_authority=current_sync)
        revision,digest=plan['revision'],plan['digest'];pre_reserved=True
        if not await guard(): return {'state':'unknown','operationID':operation_id}
    subject = dict(subject)
    association = plan.get('artifact_association')
    reserved = plan.get('artifact_set')
    if association is None and (role != 'metaplan' or read): return unavailable
    if association is None and not status and not read and reserved is None:
        reserved = reserve_artifact_set(chat_id,context.owner_username,account_id=context.owner_subject_id,
            workspace_id=context.workspace_id,subject=subject,expected_revision=revision,expected_digest=digest,
            association_authority=current_sync,current_authority=current_sync)
    # A later live writer joins the same incomplete reservation; its original
    # subject remains provenance, never a present-tense authorization.
    if (not isinstance(reserved,dict) or reserved.get('account_id') != context.owner_subject_id
            or reserved.get('workspace_id') != context.workspace_id or reserved.get('plan_revision') != revision
            or reserved.get('plan_digest') != digest or not await guard()): return unavailable
    set_id=reserved.get('artifact_set_id')
    workflow_origin = None
    if not status and not read and isinstance(writer_identity,dict):
        from src.openclank.workflow_result_origin import origin_binding
        workflow_origin={'version':1,'account':context.owner_subject_id,'chat':chat_id,
            **{key:writer_identity.get(key) for key in ('sessionID','rootOperationID','actorID','executionRevision','innerTurnID','toolCallID')},
            'operationID':operation_id,'artifactSetID':set_id,'planRevision':revision,'planDigest':digest,'role':role,'name':name}
        # Validate at the already-admitted Host boundary, before any file issue.
        origin_binding('0'*64,workflow_origin)
    if association is not None:
        if status or read:
            if (not isinstance(association,dict) or association.get('artifact_set_id') != set_id
                    or association.get('account_id') != context.owner_subject_id or association.get('workspace_id') != context.workspace_id
                    or association.get('plan_revision') != revision or association.get('plan_digest') != digest
                    or reserved.get('plan_revision') != revision or reserved.get('plan_digest') != digest
                    or association.get('subject') != reserved.get('subject') or not await guard()): return unavailable
        else:
            association=join_artifact_association(chat_id,context.owner_username,artifact_set_id=set_id,
                account_id=context.owner_subject_id,workspace_id=context.workspace_id,expected_revision=revision,
                expected_digest=digest,writer_authority=current_sync,current_authority=current_sync)
        meta=(association.get('members') or {}).get('metaplan')
        if isinstance(meta,dict):
            metaplan=meta['relative_path']
        else:
            intent=reserved.get('metaplan_create')
            if not isinstance(intent,dict) or role != 'metaplan': return unavailable
            metaplan=intent.get('relative_path')
    else:
        intent=reserved.get('metaplan_create')
        metaplan=(intent.get('relative_path') if isinstance(intent,dict) else None) or plan.get('artifact_relpath') or initial_path or metaplan_relpath(str(plan.get('plan') or ''))
    relative=workflow_member_path(metaplan,role,name)
    root=os.path.realpath(workspace_root)
    target=os.path.abspath(os.path.join(root,*relative.split('/')))
    if os.path.commonpath((root,target)) != root or os.path.realpath(target) != target: return unavailable
    provider=facade._providers.get('host')
    if provider is None: return unavailable
    members=(association.get('members') or {}) if isinstance(association,dict) else {}
    if association is not None and isinstance(members.get('metaplan'),dict):
        # No member result or create is valid if the bound metaplan drifted.
        await resolve_workflow_member(facade,context,workspace_root=root,member=members['metaplan'],
                                      history_identity=history_identity,current=guard)
    async def object_tag(expected):
        return await qualified_workflow_object_tag(context,path=target,expected_revision=expected,workspace_root=root,chat_id=chat_id,
            history_root_id=history_root_id,history_root_path=history_root_path,current=guard)
    key=role if name is None else role+':'+name
    member=members.get(key)
    if role=='progress' and member is not None and (not isinstance(member,dict) or member.get('task_ref')!=task_ref): return unavailable
    if read and member is None:
        intent=reserved.get('metaplan_create') if role=='metaplan' else (association.get('create_intents') or {}).get(key)
        return {'state':'unknown' if intent is not None else 'not_found'}
    if member is not None:
        resource=await resolve_workflow_member(facade,context,workspace_root=root,member=member,
                                               history_identity=history_identity,current=guard)
        if (file_text is not None and expected_plan is not None and not member.get('pending_write')
                and expected_revision == member.get('revision') == resource.get('revision')):
            raw = file_text.encode()
            if expected_revision == {'kind':'hostFingerprint', 'value':f'sha256:{hashlib.sha256(raw).hexdigest()}:{len(raw)}'}:
                return {'state':'complete', 'operationID':operation_id, 'revision':expected_revision, 'resourceRef':resource['ref']}
        if read:
            return await workflow_read(facade,context,resource_ref=resource['ref'],resource_id=member['resource_id'],
                workspace_root=root,chat_id=chat_id,history_resource_id=member['history_resource_id'],history_identity=history_identity,current=guard,history_root_id=history_root_id,history_root_path=history_root_path)
        args=dict(facade=facade,context=context,resource_ref=resource['ref'],resource_id=member['resource_id'],
                  key=operation_id,history_resource_id=member['history_resource_id'],history_identity=history_identity,current=guard,client_factory=client_factory)
        if not status:
            pending=member.get('pending_write')
            if pending is None and expected_revision != resource.get('revision'):
                return {'state':'conflict', 'operationID':operation_id}
            if pending is not None and not (pre_reserved and pending=={'operation_id':operation_id}):
                if not isinstance(pending,dict) or not isinstance(pending.get('operation_id'),str): return unavailable
                original_id=pending['operation_id']; original=await workflow_status(**{**args,'key':original_id})
                if original.get('state')!='complete': return {'state':'unknown','operationID':original_id}
                tag=await object_tag(original['revision'])
                if tag is None: return {'state':'unknown','operationID':original_id}
                pending_artifact_write(chat_id,context.owner_username,artifact_set_id=set_id,role=role,name=name,
                    operation_id=original_id,expected_revision=revision,expected_digest=digest,writer_authority=current_sync,current_authority=current_sync,settle=True,committed_revision=original['revision'],committed_object_tag=tag)
                if original_id==operation_id:
                    return {'state':'complete','operationID':original_id,'resourceRef':resource['ref'],'revision':original['revision']}
                if not await guard(): return unavailable
            if not pre_reserved:
                pending_artifact_write(chat_id,context.owner_username,artifact_set_id=set_id,role=role,name=name,
                    operation_id=operation_id,expected_revision=revision,expected_digest=digest,writer_authority=current_sync,current_authority=current_sync)
        result=await workflow_status(**args) if status else await workflow_replace(**args,expected_revision=expected_revision,text=file_text if file_text is not None else text,workflow_origin=workflow_origin)
        settle_status = settle_original and status and member.get('pending_write') == {'operation_id': operation_id}
        if (not status or settle_status) and result.get('state')=='complete':
            if not await guard(): return {'state':'unknown','operationID':operation_id}
            tag=await object_tag(result['revision'])
            if tag is None: return {'state':'unknown','operationID':operation_id}
            pending_artifact_write(chat_id,context.owner_username,artifact_set_id=set_id,role=role,name=name,
                operation_id=operation_id,expected_revision=revision,expected_digest=digest,writer_authority=current_sync,current_authority=current_sync,settle=True,committed_revision=result['revision'],committed_object_tag=tag)
        if status and result.get('state') == 'unknown':
            original_intent=reserved.get('metaplan_create') if role=='metaplan' else (association.get('create_intents') or {}).get(key)
            if isinstance(original_intent,dict) and original_intent.get('operation_id')==operation_id:
                original=await workflow_create_status(client_factory=client_factory,repository=provider.operation_store,
                    account=context.owner_subject_id,workspace=context.workspace_id,session_id=original_intent['writer_session_id'],key=operation_id,path=target,current=guard)
                if original.get('state') == 'committed':
                    return {'state':'complete','operationID':operation_id,'resourceRef':resource['ref'],'revision':original['revision']}
        if result.get('state') == 'complete': return {'state':'complete','operationID':operation_id,'resourceRef':resource['ref'],'revision':result['revision']}
        return {'state':result.get('state','unknown'),'operationID':operation_id}
    intent = reserved.get('metaplan_create') if role == 'metaplan' else (association.get('create_intents') or {}).get(key)
    if status:
        if not isinstance(intent,dict) or intent.get('operation_id') != operation_id or intent.get('relative_path') != relative: return unavailable
        result=await workflow_create_status(client_factory=client_factory,repository=provider.operation_store,account=context.owner_subject_id,
            workspace=context.workspace_id,session_id=intent['writer_session_id'],key=operation_id,path=target,current=guard)
        return {'state':'partial' if result.get('state') == 'committed' else 'unknown' if result.get('state') in {'unknown','not_applied'} else 'unavailable','operationID':operation_id}
    if expected_revision is not None or not isinstance(text,str): return unavailable
    if role == 'metaplan' and text.strip() != str(plan.get('plan') or '').strip(): return unavailable
    old=intent
    if isinstance(old,dict):
        original=old.get('operation_id')
        checked=await workflow_create_status(client_factory=client_factory,repository=provider.operation_store,account=context.owner_subject_id,
            workspace=context.workspace_id,session_id=old['writer_session_id'],key=original,path=target,current=guard)
        if checked.get('state') != 'committed': return {'state':'unknown','operationID':original}
        try:
            observed=await provider.stat(context,origin_id=_origin(target))
            resource=facade._resource(context,'host',observed,parent_stable_id=None)
            history_id=await history_identity(target)
            if (observed.origin_id != _origin(target) or observed.kind != 'file' or resource.get('revision') != checked['revision']
                    or not isinstance(history_id,str) or not history_id.startswith('file:') or not await guard()):
                return {'state':'partial','operationID':original}
            if association is None:
                association=bind_artifact_association(chat_id,context.owner_username,
                    {'version':1,'account_id':context.owner_subject_id,'workspace_id':context.workspace_id,
                     'subject':reserved['subject'],'metaplan_resource_id':resource['id']},expected_revision=revision,expected_digest=digest,
                    association_authority=current_sync,current_authority=current_sync)
            tag=await object_tag(resource['revision'])
            if tag is None: return {'state':'partial','operationID':original}
            bind_artifact_member(chat_id,context.owner_username,artifact_set_id=set_id,role=role,name=name,relative_path=relative,
                resource_id=resource['id'],history_resource_id=history_id,revision=resource['revision'],object_tag=tag,expected_revision=revision,expected_digest=digest,
                writer_authority=current_sync,current_authority=current_sync,task_ref=task_ref)
            if not await guard(): return {'state':'partial','operationID':original}
            return {'state':'complete','operationID':original,'resourceRef':resource['ref'],'revision':resource['revision']}
        except Exception:
            return {'state':'partial','operationID':original}
    parent_path=os.path.dirname(target)
    try:
        entry=await provider.stat(context,origin_id=_origin(parent_path))
    except Exception:
        from src.openclank.workflow_file_access import ensure_workflow_parent
        if not prepare_parent or not await ensure_workflow_parent(facade, context, workspace_root=root, relative=relative,
                chat_id=chat_id, history_root_id=history_root_id, history_root_path=history_root_path, current=guard):
            return unavailable
        entry = await provider.stat(context, origin_id=_origin(parent_path))
    if entry.origin_id != _origin(parent_path) or entry.kind not in {'folder','provider_root'}: return unavailable
    parent=facade._resource(context,'host',entry,parent_stable_id=None)
    if role == 'metaplan':
        record_metaplan_create(chat_id,context.owner_username,artifact_set_id=set_id,operation_id=operation_id,writer_session_id=writer_session_id,
            relative_path=relative,expected_revision=revision,expected_digest=digest,writer_authority=current_sync,current_authority=current_sync)
    else:
        record_member_create(chat_id,context.owner_username,artifact_set_id=set_id,role=role,name=name,operation_id=operation_id,writer_session_id=writer_session_id,
            relative_path=relative,expected_revision=revision,expected_digest=digest,writer_authority=current_sync,current_authority=current_sync,task_ref=task_ref)
    async def bind(resource,history_id):
        nonlocal association
        if await guard() is not True or current_sync() is not True: return False
        if association is None:
            association=bind_artifact_association(chat_id,context.owner_username,
                {'version':1,'account_id':context.owner_subject_id,'workspace_id':context.workspace_id,
                 'subject':reserved['subject'],'metaplan_resource_id':resource['id']},expected_revision=revision,expected_digest=digest,
                association_authority=current_sync,current_authority=current_sync)
        tag=await object_tag(resource['revision'])
        if tag is None: return False
        bind_artifact_member(chat_id,context.owner_username,artifact_set_id=set_id,role=role,name=name,relative_path=relative,
            resource_id=resource['id'],history_resource_id=history_id,revision=resource['revision'],object_tag=tag,expected_revision=revision,expected_digest=digest,
            writer_authority=current_sync,current_authority=current_sync,task_ref=task_ref)
        return True
    result=await workflow_create(facade,context,parent_ref=parent['ref'],name=os.path.basename(target),text=file_text if file_text is not None else text,
        expected_parent_revision=parent['revision'],key=operation_id,session_id=writer_session_id,client_factory=client_factory,current=guard,history_identity=history_identity,bind=bind,workflow_origin=workflow_origin)
    if result.get('state') == 'complete':
        resource=result['resource']; return {'state':'complete','operationID':operation_id,'resourceRef':resource['ref'],'revision':resource['revision']}
    return {'state':result.get('state','unknown'),'operationID':operation_id}

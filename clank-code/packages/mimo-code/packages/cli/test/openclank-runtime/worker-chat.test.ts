import { expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionRunState } from "@/session/run-state"
import { ActorRegistry } from "@/actor/registry"
import { AppRuntime } from "@/effect/app-runtime"
import { nativeActorInput, nativeQuestionBoundary } from "@/openclank-runtime/actor-input"
import type { DriverCredentialCallback } from "@/openclank-runtime/credential-client"
import { createO08ToolBridge } from "@/openclank-runtime/o08-tool-bridge"
import { Instance } from "@/project/instance"
import { NativeChildIngress, NativeProviderIngress, ownNativeProviderIngress } from "@/provider/native-driver-ingress"
import { Session } from "@/session"
import { Database } from "@/storage"
import { MessageTable, PartTable } from "@/session/session.sql"
import { MessageID, PartID } from "@/session/schema"
import { tmpdir } from "../fixture/fixture"

for (const actorID of ["main","worker-one"]) test("owner steers a live " + actorID + " and reads its durable receipt", async () => {
  await using tmp = await tmpdir({git:true})
  await Instance.provide({directory:tmp.path, fn: async () => {
    const session = await AppRuntime.runPromise(Session.Service.use(service => service.create()))
    const owner = "fixture-owner", chat = "fixture-chat"
    if (actorID !== "main") await AppRuntime.runPromise(ActorRegistry.Service.use(registry => registry.register({sessionID:session.id,
      actorID, parentActorID:"main", mode:"subagent", agent:"build", description:"Check the sidebar", contextMode:"none",
      effectiveModel:{providerID:"conn",modelID:"model"},background:true, lifecycle:"persistent", hostContext:{chatID:chat,accountID:owner}})))
    const rev = (await AppRuntime.runPromise(ActorRegistry.Service.use(registry => registry.beginExecution(session.id, actorID))))!
    const identity = {sessionID:session.id, actorID, executionRevision:rev, rootOperationID:"root", innerTurnID:"inner"}
    const callback = {} as DriverCredentialCallback
    const control = new AbortController()
    const bridge = createO08ToolBridge({identity, questionScope:{owner,stableChatID:chat}, registryTools:[], mcpTools:[], hostTools:[], policy:{},
      limit:2, ingressID:"worker_ingress", ingressHash:"a".repeat(64), callback, signal:control.signal})
    const proof = (actorID === "main" ? NativeProviderIngress : NativeChildIngress).parse({ingress_id:"worker_ingress",engine_session_id:session.id,root_operation_id:"root",
      actor_id:actorID,o08_tool_policy:{json_preview:true},o08_registry_tools:["json_preview"],tool_step_limit:2,execution_revision:rev,connection_id:"conn",account_id:"account",credential_revision:1,binding_revision:1,
      model_route_id:"route",model_id:"model",binding_id:"worker_binding",endpoint:"https://provider.invalid/v1",
      npm:"@ai-sdk/openai-compatible",family_id:"openai-compatible",adapter_id:"openai-chat",context_limit:8192,output_limit:256})
    const origin = MessageID.ascending()
    Database.use(db => db.insert(MessageTable).values({ id:origin,session_id:session.id,agent_id:actorID,
      data:{role:"user"} as typeof MessageTable.$inferInsert.data,time_created:Date.now(),time_updated:Date.now() }).run())
    const slicePath = ".clanker/futures/sidebar/narrow-layout.md"
    const taskPart = {type:"text" as const, text:"Check the sidebar", metadata:{workerSlice:{path:slicePath, executionRevision:rev}}}
    Database.use(db => db.insert(PartTable).values({id:PartID.ascending(),message_id:origin,session_id:session.id,data:taskPart}).run())
    const close = ownNativeProviderIngress(proof, origin, callback, control.signal, () => undefined, bridge)
    const call = (action:string, args:object, who=owner, selected=actorID, host=chat) => nativeActorInput({
      owner_subject_id:who, session_id:host, payload:{action,actorID:selected,arguments:args,binding:{mapRevision:1,mappingRevision:1,workspaceRevision:1}},
    }, session.id)
    const selection = {sessionID:session.id,executionRevision:rev}
    const input = {...selection, requestID:"owner-input", text:"Check the narrow layout, too."}
    try {
      if (actorID === "main") {
        const steer = {rootOperationID:"root",requestID:"main-input",text:"Use the current settings"}
        await expect(call("steer_worker",{...steer,rootOperationID:"other"})).rejects.toThrow()
        await expect(call("steer_worker",steer,"foreign")).rejects.toThrow()
        const saved = await call("steer_worker",steer)
        expect(await call("steer_worker",steer)).toEqual(saved)
        nativeQuestionBoundary(session.id,actorID,false,0)
        expect(await call("list_receipts",{limit:10})).toMatchObject({items:[{requestID:steer.requestID,text:steer.text,state:"consumed"}]})
        return
      }
      expect(await call("list_workers",{limit:10},owner,"main")).toMatchObject({items:[{actorID,parentActorID:"main",description:"Check the sidebar",slicePath}]})
      expect(await call("list_workers",{limit:10},"foreign","main")).toMatchObject({items:[]})
      await expect(call("inspect_worker",selection,"foreign")).rejects.toThrow()
      await expect(call("inspect_worker",selection,owner,actorID,"other-chat")).rejects.toThrow()
      await expect(call("steer_worker",{...input,sessionID:"ses_stale"})).rejects.toThrow()
      await expect(call("steer_worker",{...input,executionRevision:rev+1})).rejects.toThrow()
      const receipt = await call("steer_worker",input)
      expect(await call("steer_worker",input)).toEqual(receipt)
      await expect(call("steer_worker",{...input,text:"different"})).rejects.toThrow()
      nativeQuestionBoundary(session.id,actorID,false,0)
      expect(await call("inspect_worker",selection)).toMatchObject({canSend:true,messages:[{role:"user",text:input.text},{role:"user",text:"Check the sidebar"}]})
      const nestedID = "nested"
    await AppRuntime.runPromise(ActorRegistry.Service.use(registry => registry.register({sessionID:session.id,
      actorID:nestedID,parentActorID:actorID,mode:"subagent",agent:"build",description:"Nested check",
      contextMode:"none",background:true,lifecycle:"persistent",effectiveModel:{providerID:"conn",modelID:"model"}})))
    await AppRuntime.runPromise(ActorRegistry.Service.use(registry => registry.beginExecution(session.id,nestedID)))
    const stopped = new Set<string>()
    for (const target of [actorID, nestedID]) {
      const entered = Promise.withResolvers<void>()
      const work = Effect.sync(() => entered.resolve()).pipe(Effect.andThen(Effect.never),
        Effect.ensuring(Effect.sync(() => { stopped.add(target); if (target === actorID) close() })))
      await AppRuntime.runPromise(SessionRunState.Service.use(s => s.start(session.id,target,Effect.die("stopped"),work)))
      await entered.promise
    }
    const cancel = { executionRevision:rev,rootOperationID:"root",innerTurnID:"inner" }
    await call("cancel_execution",{...cancel,innerTurnID:"old-inner"})
    expect(stopped.size).toBe(0)
    expect(await call("cancel_execution",cancel)).toEqual({stopped:true})
    expect(stopped).toEqual(new Set([actorID,nestedID]))
    for (const target of stopped) {
      expect(await AppRuntime.runPromise(ActorRegistry.Service.use(registry => registry.get(session.id,target))))
        .toMatchObject({status:"idle",lastOutcome:"cancelled"})
    }
    control.abort()
      expect(await call("inspect_worker",selection)).toMatchObject({canSend:false})
      await expect(call("steer_worker",{...input,requestID:"next"})).rejects.toThrow()
    } finally {
      close()
    }
  }})
})

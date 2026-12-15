import { expect, test } from "bun:test"
import { AppRuntime } from "@/effect/app-runtime"
import { nativeActorInput } from "@/openclank-runtime/actor-input"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID } from "@/session/schema"
import { ProviderTest } from "../fake/provider"
import { tmpdir } from "../fixture/fixture"

test("manual trim is idle-only and shrinks root context without altering the saved text", async () => {
  await using dir = await tmpdir({git:true})
  await Instance.provide({directory:dir.path, fn: async () => {
    const session = await AppRuntime.runPromise(Session.Service.use(s => s.create()))
    const model = ProviderTest.model()
    const longText = "a".repeat(1200) + "original-middle" + "b".repeat(1200)
    const add = async (role: "assistant" | "user", actorID: string, parentID: MessageID) => {
      const id = MessageID.ascending()
      const base = {id, agentID:actorID, sessionID:session.id, time:{created:Date.now()}, agent:"build"}
      const info: MessageV2.Info = role === "user" ? {...base,role,model:{modelID:model.id,providerID:model.providerID}} :
        {...base,role,parentID,mode:"build",modelID:model.id,providerID:model.providerID,path:{cwd:dir.path,root:dir.path},
          cost:0,tokens:{input:1,output:1,reasoning:0,cache:{read:0,write:0}}}
      await AppRuntime.runPromise(Session.Service.use(s => s.updateMessage(info)))
      await AppRuntime.runPromise(Session.Service.use(s => s.updatePart({id:PartID.ascending(), messageID:id,
        sessionID:session.id,type:"text",text:longText,
        ...(role === "assistant" ? {metadata:{openai:{itemId:"msg_original",phase:"final_answer"}}} : {})})))
      return id
    }
    const ids: MessageID[] = []
    for (let i=0;i<3;i++) {
      const parentID = await add("user","main",MessageID.ascending())
      ids.push(await add("assistant","main",parentID))
    }
    const child = await add("assistant","child",MessageID.ascending())
    const compact = (busy: boolean) => nativeActorInput({owner_subject_id:"test", session_id:"chat",
      payload:{actorID:"main",action:"compact_context",arguments:{},binding:{mapRevision:1,mappingRevision:1,workspaceRevision:1}}},
      session.id, () => busy)
    expect(await compact(true)).toEqual({busy:true})
    expect(await compact(false)).toMatchObject({parts:1,changed:true})
    expect(await compact(false)).toMatchObject({parts:0,changed:false})
    const get = (id:MessageID) => MessageV2.get({sessionID:session.id,messageID:id})
    expect(get(ids[0]!).parts[0]).toMatchObject({text:longText})
    expect(get(child).parts[0]).not.toHaveProperty("contextSelection")
    const before = await MessageV2.toModelMessages([get(ids[0]!)],model)
    expect(JSON.stringify(before)).toContain("older reply shortened")
    expect(JSON.stringify(before)).not.toContain("original-middle")
    expect(JSON.stringify(before)).not.toContain("msg_original")
    const tail = await MessageV2.toModelMessages([get(ids[1]!),get(ids[2]!)],model)
    expect(JSON.stringify(tail)).toContain("original-middle")
  }})
})

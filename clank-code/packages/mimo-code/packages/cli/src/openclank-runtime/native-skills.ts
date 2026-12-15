import z from "zod"
import { nativeIngressForActor } from "@/provider/native-driver-ingress"
import type { Skill } from "@/skill"
import type { Tool } from "@/tool"

const Installed = z.strictObject({
  name: z.string().min(1).max(128), description: z.string().max(4096), aliases: z.array(z.string()).max(64),
  skillID: z.string().min(1).max(128), revision: z.number().int().positive(), contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  source: z.string().nullish(), sourceStatus: z.string().nullish(), trust: z.enum(["published", "verified", "waived"]),
  platforms: z.array(z.string()).max(128), requiresToolsets: z.array(z.string()).max(128),
  domainRefs: z.array(z.strictObject({ block_id: z.string().min(1).max(512), revision: z.number().int().positive() })).max(64).optional(),
})

export function nativeInstalledSkills(ctx: Tool.Context) {
  const ingress = nativeIngressForActor(ctx.sessionID, ctx.actorID ?? "main")
  const callID = ctx.callID
  const use = ingress?.useSkill
  if (!use || !callID) return
  return {
    async list(explicit?: string): Promise<Skill.Info[]> {
      const reply = z.strictObject({items: z.array(Installed).max(128)}).parse(
        await use(callID, ctx.abort, "list", explicit ? {explicit} : {}),
      )
      return reply.items.map(({source, sourceStatus, ...item}) => ({ ...item, source: source ?? undefined,
        sourceStatus: sourceStatus ?? undefined, status: "published", location: `openclank://skills/${item.skillID}`, content: "" }))
    },
    async load(item: Skill.Info, explicit: boolean, reference?: string, domain?: { block_id: string; revision: number }) {
      const reply = z.strictObject({body: z.string()}).parse(await use(callID, ctx.abort, "load", {
        name: item.name, skillID: item.skillID, revision: item.revision, contentHash: item.contentHash, explicit,
        ...(reference !== undefined && {reference}),
        ...(domain !== undefined && {domain}),
      }))
      return `<skill_content name="${item.name.replaceAll('"', '&quot;')}">\n# Skill: ${item.name}\n\n${reply.body.trim()}\n</skill_content>`
    },
  }
}

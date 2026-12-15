import z from "zod"
import { Effect } from "effect"
import { Ripgrep } from "../file/ripgrep"
import { Flag } from "../flag/flag"
import { Agent } from "../agent/agent"
import { Skill } from "../skill"
import { searchSkills } from "../skill/search"
import * as Tool from "./tool"
import { renderSkillContent } from "./skill-content"
import { nativeInstalledSkills } from "@/openclank-runtime/native-skills"
import { Permission } from "@/permission"

const Parameters = z.object({
  query: z
    .string()
    .describe(
      "Rewritten skill query containing the action, input, desired output, and audience when those details are available.",
    ),
})

export const SkillSearchTool = Tool.define(
  "skill_search",
  Effect.gen(function* () {
    const skill = yield* Skill.Service
    const rg = yield* Ripgrep.Service
    const agents = yield* Agent.Service

    return {
      description: [
        "Search the available skills using exact ID/name/alias matching and BM25 relevance.",
        "Include: action, input, desired output, and audience. Omit dimensions the user did not provide.",
        "An exact high-confidence match is loaded automatically; uncertain matches are returned for you to assess.",
      ].join("\n"),
      parameters: Parameters,
      execute: (params: z.infer<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          // A miss may come from a skill created since this turn's rescan: rescan
          // once before reporting no match.
          let agent = yield* agents.get(ctx.agent)
          const installed = nativeInstalledSkills(ctx)
          const catalogue = installed ? yield* Effect.promise(() => installed.list()) : []
          const merge = (rows: Skill.Info[]) => [...rows.filter((item) => item.bundled || !catalogue.some((entry) => entry.name === item.name)),
            ...catalogue.filter((item) => !rows.some((entry) => entry.bundled && entry.name === item.name) &&
              Permission.evaluate("skill", item.name, agent.permission).action !== "deny")]
          let available = merge(yield* skill.modelInvocable(agent))
          let results = searchSkills(params.query, available)
          if (results.length === 0) {
            yield* skill.reload()
            agent = yield* agents.get(ctx.agent)
            available = merge(yield* skill.modelInvocable(agent))
            results = searchSkills(params.query, available)
          }
          if (results.length === 0) {
            return {
              title: "No matching skill",
              output: JSON.stringify({ status: "no_match", results: [], loaded_skill_id: null }, null, 2),
              metadata: { status: "no_match", loadedSkillID: null as string | null },
            }
          }
          const loaded =
            results[0].score >= Flag.OPENCLANK_SKILL_SEARCH_AUTO_LOAD_THRESHOLD
              ? available.find((item) => item.name === results[0].skill_id)
              : undefined
          const payload = {
            status: "matched",
            results,
            loaded_skill_id: loaded?.name ?? null,
          }
          if (!loaded) {
            return {
              title: `Found ${results.length} skill${results.length === 1 ? "" : "s"}`,
              output: JSON.stringify(payload, null, 2),
              metadata: { status: "matched", loadedSkillID: null as string | null },
            }
          }
          yield* ctx.ask({
            permission: "skill",
            patterns: [loaded.name],
            always: [loaded.name],
            metadata: {},
          })
          const output = installed && catalogue.includes(loaded)
            ? yield* Effect.promise(() => installed.load(loaded, false))
            : (yield* renderSkillContent(loaded, rg, ctx.abort)).output

          return {
            title: `Loaded skill: ${loaded.name}`,
            output: [JSON.stringify(payload, null, 2), "", output].join("\n"),
            metadata: { status: "matched", loadedSkillID: loaded.name },
          }
        }).pipe(Effect.orDie),
    }
  }),
)

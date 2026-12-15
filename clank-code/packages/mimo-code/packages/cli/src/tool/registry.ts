import { PlanExitTool } from "./plan"
import { randomUUID } from "node:crypto"
import { Session } from "../session"
import { QuestionTool } from "./question"
import { BashTool, bashDescription } from "./bash"
import { EditTool } from "./edit"
import { MultiEditTool } from "./multiedit"
import { GlobTool } from "./glob"
import { GrepTool } from "./grep"
import { HistoryTool } from "./history"
import { EvolveHexesTool } from "./evolve-hexes"
import { JsonPreviewTool } from "./json-preview"
import { ToonPreviewTool } from "./toon-preview"
import { GcfPreviewTool } from "./gcf-preview"
import { ManageRagTool } from "./manage-rag"
import { MemoryTool } from "./memory"
import { WorkflowArtifactTool } from "./workflow-artifact"
import { ReadTool } from "./read"
import { ReadAudioTool, ReadImageTool, ReadVideoTool, supportsMedia } from "./read-media"
import { mediaToolKind, type MediaKind } from "./media-kind"
import { ViewImageTool } from "./view-image"
import { ActorTool } from "./actor"
import { TaskTool } from "./task"
import { CronTool } from "./cron"
import { WorkflowTool } from "./workflow"
import { WebFetchTool } from "./webfetch"
import { WriteTool } from "./write"
import { NotebookEditTool } from "./notebook-edit"
import { InvalidTool } from "./invalid"
import { SkillTool } from "./skill"
import { SkillSearchTool } from "./skill-search"
import { MCP_TOOL_SEARCH_ID, McpToolSearchTool } from "./mcp-tool-search"
import * as Tool from "./tool"
import * as ToolSettlement from "./settlement"
import { Config } from "../config"
import { type ToolContext as PluginToolContext, type ToolDefinition } from "@mimo-ai/plugin"
import z from "zod"
import { Plugin } from "../plugin"
import { Provider } from "../provider"
import { Worktree } from "../worktree"
import { Git } from "../git"
import { ProviderID, type ModelID } from "../provider/schema"
import { WebSearchTool, xiaomiGatewayEnabled } from "./websearch"
import { isXiaomiFamilyProvider } from "@/provider/xiaomi-family"
import { CodeSearchTool } from "./codesearch"
import { Flag } from "@/flag/flag"
import { Log } from "@/util"
import { LspTool } from "./lsp"
import * as Truncate from "./truncate"
import { SessionCwd } from "./session-cwd"
import { ApplyPatchTool } from "./apply_patch"
import { Effect, Exit, Layer, Context } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
import * as CrossSpawnSpawner from "@/effect/cross-spawn-spawner"
import { Ripgrep } from "../file/ripgrep"
import { Format } from "../format"
import { InstanceState } from "@/effect"
import { Question } from "../question"
import { Todo } from "../session/todo"
import { LSP } from "../lsp"
import { Instruction } from "../session/instruction"
import { AppFileSystem } from "@mimo-ai/shared/filesystem"
import { Bus } from "../bus"
import { Agent } from "../agent/agent"
import { hasActorTool } from "@/agent/config"
import { Skill } from "../skill"
import { Permission } from "@/permission"
import { ActorRegistry } from "@/actor/registry"
import { ActorWaiter } from "@/actor/waiter"
import { Team } from "@/team"
import { Memory } from "@/memory"
import { History } from "@/history"
import { SessionCheckpoint } from "@/session/checkpoint"
import { TaskRegistry } from "@/task/registry"
import { defaultLayer as SchedulerDefaultLayer } from "@/cron/scheduler"
import { Auth } from "@/auth"
import * as BashInteractive from "./bash-interactive"
import { BuiltinWorkflow } from "@/workflow/builtin"
import { ToolScriptTool, renderToolScriptDeclarations } from "./tool-script"
import { NativeAnalysisTool } from "./native-analysis"
import { GPT_TOP_LEVEL_TOOLS, TOOL_SCRIPT_EXCLUDED, toolScriptRegistry } from "./tool-script-ref"
import { type HarnessMode, usesCodexMode } from "./gpt"
import { ManageFilesTool } from "./manage-files"
import { ManagedProvider } from "@/acp/managed-provider"
import { activeAnalysisProfile } from "./native-analysis-profile"
import { RecoverableError } from "./recoverable"
import type { ToolWitness } from "../session/recovery-profile"

const log = Log.create({ service: "tool.registry" })

export function renderWorkflowCatalog(): string {
  const list = BuiltinWorkflow.list()
  if (list.length === 0) return ""
  const entries = list.map((w) => {
    const phases = w.phases?.length ? "\n  Phases: " + w.phases.map((p) => p.title).join(" → ") : ""
    const when = w.whenToUse ? `\n  When to use: ${w.whenToUse}` : ""
    return `- ${w.name}: ${w.description}${when}${phases}`
  })
  return [
    "",
    "## Built-in workflows",
    'These named workflows are available via operation "run" with `name`. When a request matches one, invoke it instead of writing a script from scratch:',
    "",
    ...entries,
    "",
    'Invoke a built-in: workflow({ operation: "run", name: "deep-research", args: "<the refined request>" })',
  ].join("\n")
}

const reservedConflictWarned = new Set<string>()

type ActorDef = Tool.InferDef<typeof ActorTool>
type ReadDef = Tool.InferDef<typeof ReadTool>
type ReadMediaDef = Tool.InferDef<typeof ReadImageTool>
type Named = { actor: ActorDef; read: ReadDef; media: Record<MediaKind, ReadMediaDef> }

type State = Named & {
  generation: string
  custom: Tool.Def[]
  builtin: Tool.Def[]
}

/** Private original-owner witness; not an execution or capture grant. */
export type MemoryDefinitionWitness = Readonly<{id:"memory" | "question";description:string;schemaJSON:string; current:()=>Effect.Effect<boolean>}>
export type ArgumentDefinitionWitness = Readonly<{id:"glob" | "grep";description:string;schemaJSON:string; current:()=>Effect.Effect<boolean>}>
export interface Interface {
  readonly argumentDefinitionWitness?: (tool: Tool.Def) => ArgumentDefinitionWitness | undefined
  readonly memoryDefinitionWitness?: (tool: Tool.Def) => MemoryDefinitionWitness | undefined
  readonly recoveryWitness?: (tool: Tool.Def) => ToolWitness | undefined
  readonly recoveryDirectFile?: (tool: Tool.Def) => boolean
  readonly recoveryEnvironment?: () => Effect.Effect<{formatter:import("../session/recovery-profile").FormatterWitness; lsp:import("../session/recovery-profile").EffectOwnerWitness; bus:import("../session/recovery-profile").EffectOwnerWitness} | undefined>
  readonly provenanceGeneration?: () => Effect.Effect<string>
  readonly isBuiltinDefinition?: (tool: Tool.Def) => boolean
  readonly ids: () => Effect.Effect<string[]>
  readonly metadata: () => Effect.Effect<Array<{
    id: string
    source: "builtin" | "extension"
    registered: boolean
    reason: string
  }>>
  readonly all: () => Effect.Effect<Tool.Def[]>
  readonly named: () => Effect.Effect<Named>
  readonly tools: (model: {
    providerID: ProviderID
    modelID: ModelID
    apiModelID?: string
    family?: string
    agent: Agent.Info
    harness?: HarnessMode
    argumentWitness?: boolean
  }) => Effect.Effect<Tool.Def[]>
  readonly registered: (model: {
    providerID: ProviderID
    modelID: ModelID
    apiModelID?: string
    family?: string
    agent: Agent.Info
    harness?: HarnessMode
    argumentWitness?: boolean
  }) => Effect.Effect<Tool.Def[]>
  readonly reload: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ToolRegistry") {}

// Registry self-provides leaf layers (e.g. Git) rather than leaking them as
// external requirements onto every consumer (production wiring + test harnesses).
export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const plugin = yield* Plugin.Service
    const agents = yield* Agent.Service
    const skill = yield* Skill.Service
    const truncate = yield* Truncate.Service
    // These are the same owner instances supplied to the original edit/write factories.
    const recoveryFormatter = yield* Format.Service
    const recoveryLsp = yield* LSP.Service
    const recoveryBus = yield* Bus.Service
    const provider = yield* Provider.Service

    const invalid = yield* InvalidTool
    const actor = yield* ActorTool
    const read = yield* ReadTool
    const readImage = yield* ReadImageTool
    const readAudio = yield* ReadAudioTool
    const readVideo = yield* ReadVideoTool
    const viewimage = yield* ViewImageTool
    const question = yield* QuestionTool
    const lsptool = yield* LspTool
    const planexit = yield* PlanExitTool
    const webfetch = yield* WebFetchTool
    const websearch = yield* WebSearchTool
    const bash = yield* BashTool
    const codesearch = yield* CodeSearchTool
    const globtool = yield* GlobTool
    const writetool = yield* WriteTool
    const notebookedit = yield* NotebookEditTool
    const edit = yield* EditTool
    const greptool = yield* GrepTool
    const patchtool = yield* ApplyPatchTool
    const skilltool = yield* SkillTool
    const skillsearch = yield* SkillSearchTool
    const mcptoolsearch = yield* McpToolSearchTool
    const historytool = yield* HistoryTool
    const evolvehexes = yield* EvolveHexesTool
    const jsonpreview = yield* JsonPreviewTool
    const toonpreview = yield* ToonPreviewTool
    const gcfpreview = yield* GcfPreviewTool
    const managerag = yield* ManageRagTool
    const memorytool = yield* MemoryTool
    const workflowartifact = yield* WorkflowArtifactTool
    const tasktool = yield* TaskTool
    const crontool = yield* CronTool
    const workflowtool = yield* WorkflowTool
    const toolscript = yield* ToolScriptTool
    const nativeAnalysis = yield* NativeAnalysisTool
    const managefiles = yield* ManageFilesTool
    const agent = yield* Agent.Service

    const recoveryDefinitions = new WeakMap<Tool.Def, { factory: { init: Function } }>()
    const argumentDefinitions = new WeakMap<Tool.Def, {factory:{init:Function};id:"glob"|"grep"}>()
    const memoryDefinitions = new WeakMap<Tool.Def, {factory:{init:Function};id:"memory" | "question"}>()
    const state = yield* InstanceState.make<State>(
      Effect.fn("ToolRegistry.state")(function* (ctx) {
        const custom: Tool.Def[] = []

        function fromPlugin(id: string, def: ToolDefinition): Tool.Def {
          return {
            id,
            parameters: z.object(def.args),
            description: def.description,
            execute: (args, toolCtx) =>
              Effect.gen(function* () {
                const managed = yield* Effect.tryPromise({
                  try: () => ManagedProvider.admitManagedSessionBinding(toolCtx.sessionID),
                  catch: () => new RecoverableError("managed session binding is unavailable or reconciling"),
                }).pipe(Effect.orDie)
                  if (ManagedProvider.enabled() && (!managed || managed.transition)) {
                    throw new Error("managed session binding is unavailable or reconciling")
                }
                const pluginCtx: PluginToolContext = {
                  ...toolCtx,
                  ask: (req) => toolCtx.ask(req),
                  directory: SessionCwd.get(toolCtx.sessionID),
                  worktree: ctx.worktree,
                }
                return yield* ToolSettlement.promise(
                  (signal) => def.execute(args as any, {
                    ...pluginCtx,
                    abort: AbortSignal.any([toolCtx.abort, signal]),
                  }),
                  (exit) => Effect.gen(function* () {
                    const result = Exit.isSuccess(exit) ? exit.value : yield* Effect.failCause(exit.cause)
                    const output = typeof result === "string" ? result : result.output
                    const metadata = typeof result === "string" ? {} : (result.metadata ?? {})
                    const info = yield* agent.get(toolCtx.agent)
                    const out = yield* truncate.output(output, {}, info, {
                      owner: managed?.owner ?? process.env.OPEN_CLANK_OWNER ?? "",
                      workspace: SessionCwd.get(toolCtx.sessionID),
                      sessionID: toolCtx.sessionID,
                      ...(toolCtx.callID ? { callID: toolCtx.callID } : {}),
                    })
                    const normalized = {
                      title: "",
                      output: out.truncated ? out.content : output,
                      metadata: {
                        ...metadata,
                        truncated: out.truncated,
                        ...(out.truncated && { outputPath: out.outputPath }),
                      },
                    }
                    yield* ToolSettlement.record(toolCtx.callID, Effect.succeed(normalized))
                    return normalized
                  }),
                ).pipe(Effect.orDie)
              }),
          }
        }

        const plugins = yield* plugin.list()
        for (const p of plugins) {
          for (const [id, def] of Object.entries(p.tool ?? {})) {
            custom.push(fromPlugin(id, def))
          }
        }

        yield* config.get()
        const questionEnabled =
          ["app", "cli", "desktop"].includes(Flag.OPENCLANK_CLIENT) || Flag.OPENCLANK_ENABLE_QUESTION_TOOL

        const tool = yield* Effect.all({
          invalid: Tool.init(invalid),
          bash: Tool.init(bash),
          read: Tool.init(read),
          readImage: Tool.init(readImage),
          readAudio: Tool.init(readAudio),
          readVideo: Tool.init(readVideo),
          viewimage: Tool.init(viewimage),
          glob: Tool.init(globtool),
          grep: Tool.init(greptool),
          edit: Tool.init(edit),
          write: Tool.init(writetool),
          notebookedit: Tool.init(notebookedit),
          actor: Tool.init(actor),
          fetch: Tool.init(webfetch),
          search: Tool.init(websearch),
          code: Tool.init(codesearch),
          skill: Tool.init(skilltool),
          skillsearch: Tool.init(skillsearch),
          mcptoolsearch: Tool.init(mcptoolsearch),
          patch: Tool.init(patchtool),
          question: Tool.init(question),
          lsp: Tool.init(lsptool),
          planexit: Tool.init(planexit),
          memory: Tool.init(memorytool),
          workflowartifact: Tool.init(workflowartifact),
          history: Tool.init(historytool),
          evolvehexes: Tool.init(evolvehexes),
          jsonpreview: Tool.init(jsonpreview),
          toonpreview: Tool.init(toonpreview),
          gcfpreview: Tool.init(gcfpreview),
          task: Tool.init(tasktool),
          cron: Tool.init(crontool),
          workflow: Tool.init(workflowtool),
          toolscript: Tool.init(toolscript),
          nativeAnalysis: Tool.init(nativeAnalysis),
          managefiles: Tool.init(managefiles),
          managerag: Tool.init(managerag),
        })

        argumentDefinitions.set(tool.glob, {factory:globtool,id:"glob"})
        argumentDefinitions.set(tool.grep, {factory:greptool,id:"grep"})
        memoryDefinitions.set(tool.memory, {factory:memorytool,id:"memory"})
        memoryDefinitions.set(tool.question, {factory:question,id:"question"})
        recoveryDefinitions.set(tool.edit, { factory: edit })
        recoveryDefinitions.set(tool.write, { factory: writetool })
        recoveryDefinitions.set(tool.patch, { factory: patchtool })
        return {
          generation: randomUUID(),
          custom,
          builtin: [
            tool.invalid,
            ...(questionEnabled ? [tool.question] : []),
            tool.bash,
            tool.read,
            tool.readImage,
            tool.readAudio,
            tool.readVideo,
            tool.viewimage,
            tool.glob,
            tool.grep,
            tool.edit,
            tool.write,
            tool.notebookedit,
            tool.actor,
            tool.fetch,
            tool.search,
            tool.code,
            tool.mcptoolsearch,
            tool.skillsearch,
            tool.skill,
            tool.patch,
            ...(Flag.OPENCLANK_EXPERIMENTAL_LSP_TOOL ? [tool.lsp] : []),
            tool.planexit,
            tool.memory,
            ...(ManagedProvider.enabled() ? [tool.workflowartifact, tool.managerag] : []),
            tool.history,
            ...(ManagedProvider.enabled() ? [tool.evolvehexes] : []),
            tool.jsonpreview,
            tool.toonpreview,
            tool.gcfpreview,
            tool.task,
            tool.toolscript,
            ...(ManagedProvider.enabled() && !!activeAnalysisProfile() ? [tool.nativeAnalysis] : []),
            tool.managefiles,
            ...(Flag.OPENCLANK_EXPERIMENTAL_CRON ? [tool.cron] : []),
            ...(Flag.OPENCLANK_EXPERIMENTAL_WORKFLOW_TOOL ? [tool.workflow] : []),
          ],
          actor: tool.actor,
          read: tool.read,
          media: { image: tool.readImage, audio: tool.readAudio, video: tool.readVideo },
        }
      }),
    )

    const all: Interface["all"] = Effect.fn("ToolRegistry.all")(function* () {
      const s = yield* InstanceState.get(state)
      const custom = s.custom.filter((tool) => {
        if (tool.id !== MCP_TOOL_SEARCH_ID) return true
        if (!reservedConflictWarned.has(tool.id)) {
          reservedConflictWarned.add(tool.id)
          log.warn(`custom tool '${tool.id}' conflicts with a reserved built-in and was ignored`)
        }
        return false
      })
      const customIds = new Set(custom.map((t) => t.id))
      const builtins = s.builtin.filter((t) => !customIds.has(t.id))
      return [...builtins, ...custom] as Tool.Def[]
    })

    const ids: Interface["ids"] = Effect.fn("ToolRegistry.ids")(function* () {
      return (yield* all()).map((tool) => tool.id)
    })

    const metadata: Interface["metadata"] = Effect.fn("ToolRegistry.metadata")(function* () {
      const s = yield* InstanceState.get(state)
      const customIds = new Set(s.custom.map((tool) => tool.id))
      const tools = yield* all()
      return tools.map((tool) => ({
        id: tool.id,
        source: customIds.has(tool.id) ? "extension" as const : "builtin" as const,
        registered: true,
        reason: customIds.has(tool.id) ? "Registered by a loaded extension" : "Registered native built-in",
      }))
    })

    const describeWorkflow = Effect.fn("ToolRegistry.describeWorkflow")(function* () {
      return renderWorkflowCatalog()
    })

    const describeToolScript = Effect.fn("ToolRegistry.describeToolScript")(function* (defs: Tool.Def[]) {
      return renderToolScriptDeclarations(defs)
    })

    const describeTask = Effect.fn("ToolRegistry.describeTask")(function* (agent: Agent.Info) {
      const items = (yield* agents.list()).filter(
        (item) => item.mode !== "primary" && !item.hidden,
      )
      const filtered = items.filter(
        (item) => Permission.evaluate("task", item.name, agent.permission).action !== "deny",
      )
      const list = filtered.toSorted((a, b) => a.name.localeCompare(b.name))
      const description = list
        .map(
          (item) =>
            `- ${item.name}: ${item.description ?? "This subagent should only be called manually by the user."}`,
        )
        .join("\n")
      return ["Available agent types and the tools they have access to:", description].join("\n")
    })

    const available = Effect.fn("ToolRegistry.available")(function* (input: {
      providerID: ProviderID
      modelID: ModelID
      apiModelID?: string
      family?: string
      agent: Agent.Info
      harness?: HarnessMode
    }) {
      const useGPTTools = usesCodexMode(input.harness)
      const model = useGPTTools ? undefined : yield* provider
        .getModel(input.providerID, input.modelID)
        .pipe(Effect.catchDefect(() => Effect.succeed(undefined)))
      const builtin = new Set((yield* InstanceState.get(state)).builtin)
      let filtered = (yield* all()).filter((tool) => {
        const kind = builtin.has(tool) ? mediaToolKind(tool.id) : undefined
        if (kind) return !useGPTTools && supportsMedia(model, kind)
        if (tool.id === ToolScriptTool.id) return useGPTTools || Flag.OPENCLANK_ENABLE_EXEC_TOOL
        // Upstream: Exa-backed search is opt-in. Open Clank keeps web search for its own providers:
        // OpenCode, and the Xiaomi gateway when that provider is switched on (off by default).
        if (tool.id === WebSearchTool.id) {
          return (
            Flag.OPENCLANK_ENABLE_EXA ||
            input.providerID === ProviderID.opencode ||
            (xiaomiGatewayEnabled() && isXiaomiFamilyProvider(input.providerID))
          )
        }
        if (tool.id === CodeSearchTool.id) return input.providerID === ProviderID.opencode || Flag.OPENCLANK_ENABLE_EXA

        if (tool.id === ApplyPatchTool.id || tool.id === ViewImageTool.id) return useGPTTools
        if (
          tool.id === EditTool.id ||
          tool.id === MultiEditTool.id ||
          tool.id === WriteTool.id ||
          tool.id === ReadTool.id ||
          tool.id === GrepTool.id ||
          tool.id === GlobTool.id ||
          tool.id === NotebookEditTool.id
        )
          return !useGPTTools

        return true
      })

      if (input.agent.toolAllowlist) {
        const allowed = new Set(input.agent.toolAllowlist)
        const allowExecGateway =
          useGPTTools &&
          [...allowed].some((toolID) => !GPT_TOP_LEVEL_TOOLS.has(toolID) && !TOOL_SCRIPT_EXCLUDED.has(toolID))
        filtered = filtered.filter(
          (tool) =>
            tool.id === "invalid" ||
            tool.id === MCP_TOOL_SEARCH_ID ||
            allowed.has(tool.id) ||
            (tool.id === ToolScriptTool.id && allowExecGateway),
        )
      }

      // No subagent may spawn further subagents. `actor` is the only tool that
      // spawns/runs child agents, so mask it out for every `mode: "subagent"`
      // agent — native (general/explore) AND user-config-defined, which default
      // to `"*": "allow"` and would otherwise recurse. Gate on mode rather than
      // agent name so a custom subagent cannot opt itself back in.
      //
      // SYSTEM_SPAWNED_AGENT_TYPES are exempt: they are spawned by the runtime,
      // never by a model, so they pose no recursive-delegation risk. The
      // exemption is also load-bearing for checkpoint-writer, a fork agent whose
      // LLM-visible tool schema must stay byte-identical to its (primary) parent's
      // captured ForkContext.tools or the prefix cache breaks — see ForkContext
      // JSDoc in actor/spawn.ts. Its real tool authority is the actor.tools
      // whitelist set in tryStartCheckpointWriter, which already omits `actor`.
      if (!hasActorTool(input.agent)) {
        filtered = filtered.filter((tool) => tool.id !== ActorTool.id)
      }

      return { filtered, useGPTTools, builtin }
    })

    // Late-bound ref (see tool-script-ref.ts): exec dispatches through the full
    // model- and agent-filtered set, including definitions hidden from the
    // compact Codex top-level schema.
    // The optional fallback is only for direct tool tests without model context.
    toolScriptRegistry.current = (input) =>
      input ? available(input).pipe(Effect.map((result) => result.filtered)) : all()

    const memoryDefinitionWitnesses = new WeakMap<Tool.Def,MemoryDefinitionWitness>()
    const argumentDefinitionWitnesses = new WeakMap<Tool.Def, ArgumentDefinitionWitness>()
    const recoveryWitnesses = new WeakMap<Tool.Def, ToolWitness>()
    const recoveryDirectFiles = new WeakSet<Tool.Def>()
    const builtinDefinitions = new WeakSet<Tool.Def>()
    const recoveryWitness = (tool: Tool.Def) => recoveryWitnesses.get(tool)
    const definitions = Effect.fn("ToolRegistry.definitions")(function* (
      input: {
        providerID: ProviderID
        modelID: ModelID
        apiModelID?: string
        family?: string
        agent: Agent.Info
        harness?: HarnessMode
        argumentWitness?: boolean
      },
      includeHidden: boolean,
    ) {
      const availableTools = yield* available(input)
      const selected = availableTools.useGPTTools && !includeHidden
        ? availableTools.filtered.filter((tool) => GPT_TOP_LEVEL_TOOLS.has(tool.id))
        : availableTools.filtered

      return yield* Effect.forEach(
        selected,
        Effect.fnUntraced(function* (tool: Tool.Def) {
          using _ = log.time(tool.id)
          const output = {
            description: tool.id === BashTool.id && availableTools.useGPTTools ? bashDescription(true) : tool.description,
            parameters: tool.parameters,
          }
          const memoryOrigin = memoryDefinitions.get(tool)
          const argumentOrigin = input.argumentWitness === true ? argumentDefinitions.get(tool) : undefined
          const argumentInit=argumentOrigin?.factory.init
          let argumentPre:string|undefined
          if (argumentOrigin) try {const raw=JSON.stringify(z.toJSONSchema(tool.parameters));if(Buffer.byteLength(raw,'utf8')<=65536) argumentPre=raw} catch {}
          if (memoryOrigin || argumentOrigin) plugin.requestEmptyToolDefinition?.(output)
          yield* plugin.trigger("tool.definition", { toolID: tool.id }, output)
          const resolved = {
            id: tool.id,
            description: [
              output.description,
              tool.id === ActorTool.id ? yield* describeTask(input.agent) : undefined,
              tool.id === WorkflowTool.id ? yield* describeWorkflow() : undefined,
              tool.id === ToolScriptTool.id ? yield* describeToolScript(availableTools.filtered) : undefined,
            ]
              .filter(Boolean)
              .join("\n"),
            parameters: output.parameters,
            execute: tool.execute,
            formatValidationError: tool.formatValidationError,
          }
          if (availableTools.builtin.has(tool) && output.parameters === tool.parameters && output.description === tool.description &&
              (resolved.description === tool.description || tool.id === ActorTool.id)) {
            builtinDefinitions.add(resolved)
          }
          if (argumentOrigin && argumentPre && argumentOrigin.factory.init===argumentInit && resolved.id===argumentOrigin.id &&
              plugin.readEmptyToolDefinition?.(output,tool.id)===true && resolved.parameters===tool.parameters &&
              resolved.description===tool.description && resolved.execute===tool.execute) {
            try {
              const owner=yield* InstanceState.get(state), schemaJSON=JSON.stringify(z.toJSONSchema(resolved.parameters))
              if (owner.builtin.includes(tool) && schemaJSON===argumentPre) {
                const factory=argumentOrigin.factory, init=factory.init, params=resolved.parameters, description=resolved.description, execute=resolved.execute
                const current=()=>Effect.gen(function*(){
                  const next=yield* InstanceState.get(state)
                  try {return next===owner && next.generation===owner.generation && next.builtin.includes(tool) && factory.init===init &&
                    resolved.parameters===params && resolved.description===description && resolved.execute===execute &&
                    plugin.readEmptyToolDefinition?.(output,tool.id)===true && JSON.stringify(z.toJSONSchema(params))===schemaJSON}
                  catch{return false}
                })
                argumentDefinitionWitnesses.set(resolved,Object.freeze({id:argumentOrigin.id,description,schemaJSON,current}))
              }
            } catch {}
          }
          if (memoryOrigin && resolved.id === memoryOrigin.id &&
              plugin.readEmptyToolDefinition?.(output,tool.id) === true && resolved.parameters === tool.parameters &&
              resolved.description === tool.description && resolved.execute === tool.execute) {
            try {
              const owner = yield* InstanceState.get(state)
              const schemaJSON = JSON.stringify(z.toJSONSchema(resolved.parameters))
              if (owner.builtin.includes(tool) && Buffer.byteLength(schemaJSON,"utf8")<=65536) {
                const factory=memoryOrigin.factory, init=factory.init, params=resolved.parameters, description=resolved.description, execute=resolved.execute
                const current=() => Effect.gen(function* () {
                  const next=yield* InstanceState.get(state)
                  try { return next===owner && next.generation===owner.generation && next.builtin.includes(tool) &&
                    factory.init===init && resolved.parameters===params && resolved.description===description && resolved.execute===execute &&
                    plugin.readEmptyToolDefinition?.(output,tool.id)===true && JSON.stringify(z.toJSONSchema(params))===schemaJSON }
                  catch { return false }
                })
                memoryDefinitionWitnesses.set(resolved,Object.freeze({id:memoryOrigin.id,description,schemaJSON,current}))
              }
            } catch { /* Optional provenance never changes tool registration. */ }
          }
          const original = recoveryDefinitions.get(tool)
          if (original) {
            recoveryWitnesses.set(resolved, Object.freeze({ factory: original.factory, init: original.factory.init,
              initialized: tool.execute, effective: resolved.execute }))
            if (original.factory === edit || original.factory === writetool) recoveryDirectFiles.add(resolved)
          }
          return resolved
        }),
        { concurrency: "unbounded" },
      )
    })

    const tools: Interface["tools"] = Effect.fn("ToolRegistry.tools")(function* (input) {
      return yield* definitions(input, false)
    })

    const registered: Interface["registered"] = Effect.fn("ToolRegistry.registered")(function* (input) {
      return yield* definitions(input, true)
    })

    const named: Interface["named"] = Effect.fn("ToolRegistry.named")(function* () {
      const s = yield* InstanceState.get(state)
      return { actor: s.actor, read: s.read, media: s.media }
    })

    const reload: Interface["reload"] = Effect.fn("ToolRegistry.reload")(function* () {
      yield* skill.reload()
      yield* plugin.reloadFileHooks()
      yield* InstanceState.invalidate(state)
    })

    const provenanceGeneration: NonNullable<Interface["provenanceGeneration"]> = Effect.fn("ToolRegistry.provenanceGeneration")(function* () {
      return (yield* InstanceState.get(state)).generation
    })
    const recoveryEnvironment: NonNullable<Interface["recoveryEnvironment"]> = () => Effect.gen(function* () {
      if (!recoveryFormatter.recoveryWitness || !recoveryLsp.recoveryWitness || !recoveryBus.recoveryWitness) return undefined
      return {formatter:yield* recoveryFormatter.recoveryWitness(),lsp:yield* recoveryLsp.recoveryWitness(),bus:yield* recoveryBus.recoveryWitness()}
    })
    return Service.of({ ids, metadata, all, named, tools, registered, reload, provenanceGeneration, isBuiltinDefinition: (tool) => builtinDefinitions.has(tool), recoveryWitness, argumentDefinitionWitness: (tool) => argumentDefinitionWitnesses.get(tool), memoryDefinitionWitness: (tool) => memoryDefinitionWitnesses.get(tool),
      recoveryDirectFile: (tool) => recoveryDirectFiles.has(tool), recoveryEnvironment })
  }),
).pipe(Layer.provide(Git.defaultLayer))

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(Config.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(Question.defaultLayer),
    Layer.provide(Todo.defaultLayer),
    Layer.provide(Skill.defaultLayer),
    Layer.provide(Agent.defaultLayer),
    Layer.provide(Session.defaultLayer),
    Layer.provide(Provider.defaultLayer),
    Layer.provide(LSP.defaultLayer),
    Layer.provide(Instruction.defaultLayer),
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(Bus.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Format.defaultLayer),
    Layer.provide(CrossSpawnSpawner.defaultLayer),
    Layer.provide(Ripgrep.defaultLayer),
    Layer.provide(Truncate.defaultLayer),
    Layer.provide(Layer.mergeAll(ActorRegistry.defaultLayer, ActorWaiter.defaultLayer, Worktree.defaultLayer)),
    Layer.provide(Team.defaultLayer),
    Layer.provide(
      Layer.mergeAll(
        Memory.defaultLayer,
        History.defaultLayer,
        SessionCheckpoint.defaultLayer,
        TaskRegistry.defaultLayer,
        SchedulerDefaultLayer,
        Auth.defaultLayer,
      ),
    ),
  ),
)

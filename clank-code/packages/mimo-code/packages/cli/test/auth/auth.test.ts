import { describe, expect } from "bun:test"
import path from "path"
import { Effect, Layer } from "effect"
import { Auth } from "../../src/auth"
import { Global } from "../../src/global"
import * as CrossSpawnSpawner from "../../src/effect/cross-spawn-spawner"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const node = CrossSpawnSpawner.defaultLayer

const it = testEffect(Layer.mergeAll(Auth.defaultLayer, node))

describe("Auth", () => {
  it.live("set normalizes trailing slashes in keys", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com/", {
          type: "wellknown",
          key: "TOKEN",
          token: "abc",
        })
        const data = yield* auth.all()
        expect(data["https://example.com"]).toBeDefined()
        expect(data["https://example.com/"]).toBeUndefined()
      }),
    ),
  )

  it.live("set cleans up pre-existing trailing-slash entry", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com/", {
          type: "wellknown",
          key: "TOKEN",
          token: "old",
        })
        yield* auth.set("https://example.com", {
          type: "wellknown",
          key: "TOKEN",
          token: "new",
        })
        const data = yield* auth.all()
        const keys = Object.keys(data).filter((key) => key.includes("example.com"))
        expect(keys).toEqual(["https://example.com"])
        const entry = data["https://example.com"]!
        expect(entry.type).toBe("wellknown")
        if (entry.type === "wellknown") expect(entry.token).toBe("new")
      }),
    ),
  )

  it.live("remove deletes both trailing-slash and normalized keys", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com", {
          type: "wellknown",
          key: "TOKEN",
          token: "abc",
        })
        yield* auth.remove("https://example.com/")
        const data = yield* auth.all()
        expect(data["https://example.com"]).toBeUndefined()
        expect(data["https://example.com/"]).toBeUndefined()
      }),
    ),
  )

  it.live("set and remove are no-ops on keys without trailing slashes", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("anthropic", {
          type: "api",
          key: "sk-test",
        })
        const data = yield* auth.all()
        expect(data["anthropic"]).toBeDefined()
        yield* auth.remove("anthropic")
        const after = yield* auth.all()
        expect(after["anthropic"]).toBeUndefined()
      }),
    ),
  )

  // Auth.inject is the in-process channel for an embedding host (the desktop runs the engine
  // in-process). It exists so credentials never have to sit in OPENCLANK_AUTH_CONTENT, which every
  // child the engine spawns would inherit.
  // Our store is the pooled v2 format on every channel; a flat `{ provider: credential }` blob is refused.
  const store = (key: string) =>
    JSON.stringify({
      version: 2,
      revision: 1,
      pools: {
        xiaomi: {
          connectionID: "xiaomi",
          providerID: "xiaomi",
          billingLane: "legacy",
          revision: 1,
          cursor: 0,
          accounts: {
            "legacy:xiaomi": {
              id: "legacy:xiaomi",
              label: "Imported account",
              enabled: true,
              order: 0,
              revision: 1,
              credentialRevision: 1,
              credential: { type: "api", key },
            },
          },
        },
      },
    })

  it.live("mixed API metadata stays on disk when another account is updated", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const file = path.join(Global.Path.data, "auth.json")
        const original = JSON.parse(store("sk-mixed"))
        const account = original.pools.xiaomi.accounts["legacy:xiaomi"]
        account.credential.metadata = { project: "example", platform_linked: true, nested: { version: 1 } }
        yield* Effect.promise(() => Bun.write(file, JSON.stringify(original)))
        const auth = yield* Auth.Service
        expect(yield* auth.get("xiaomi")).toEqual({
          type: "api", key: "sk-mixed", metadata: { project: "example" },
        })
        yield* auth.set("example", { type: "api", key: "sk-other" })
        const persisted = yield* Effect.promise(() => Bun.file(file).json())
        expect(persisted.pools.xiaomi.accounts["legacy:xiaomi"].credential).toEqual(account.credential)
        yield* auth.remove("xiaomi")
        yield* auth.remove("example")
      }),
    ),
  )

  it.live("inject supplies credentials without touching the environment", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        Auth.inject(store("sk-injected"))
        const data = yield* (yield* Auth.Service).all()
        expect(data["xiaomi"]).toEqual({ type: "api", key: "sk-injected" })
        expect(process.env.OPENCLANK_AUTH_CONTENT).toBeUndefined()
      }).pipe(Effect.ensuring(Effect.sync(() => Auth.inject(undefined)))),
    ),
  )

  it.live("inject wins over the env channel, and clearing it falls back", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        process.env.OPENCLANK_AUTH_CONTENT = store("sk-env")
        Auth.inject(store("sk-injected"))
        const auth = yield* Auth.Service
        expect((yield* auth.all())["xiaomi"]).toEqual({ type: "api", key: "sk-injected" })
        Auth.inject(undefined)
        expect((yield* auth.all())["xiaomi"]).toEqual({ type: "api", key: "sk-env" })
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            Auth.inject(undefined)
            delete process.env.OPENCLANK_AUTH_CONTENT
          }),
        ),
      ),
    ),
  )

  it.live("a flat legacy blob is refused on the inject channel", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        Auth.inject(JSON.stringify({ xiaomi: { type: "api", key: "sk-flat" } }))
        const exit = yield* (yield* Auth.Service).all().pipe(Effect.exit)
        expect(exit._tag).toBe("Failure")
      }).pipe(Effect.ensuring(Effect.sync(() => Auth.inject(undefined)))),
    ),
  )
})

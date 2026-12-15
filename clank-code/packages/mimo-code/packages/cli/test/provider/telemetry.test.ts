import { expect, test } from "bun:test"
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base"
import { generateText } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import { providerTelemetry } from "@/provider/telemetry"

test("SDK V4 emits an opt-in correlated provider span without input or output text", async () => {
  const exporter = new InMemorySpanExporter()
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] })
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: "undisclosed reply" }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 3, text: 3, reasoning: 0 },
      },
      warnings: [],
    },
  })
  try {
    const telemetry = providerTelemetry(provider.getTracer("test"), "session.llm", { "session.id": "opaque-session" })
    expect((await generateText({ model, prompt: "undisclosed input", telemetry })).text).toBe("undisclosed reply")
    expect(exporter.getFinishedSpans().length).toBe(1)
    const span = exporter.getFinishedSpans()[0]
    expect(span.name).toBe("session.llm")
    expect(span.attributes["session.id"]).toBe("opaque-session")
    expect(span.attributes["ai.call.id"]).toBeString()
    expect(JSON.stringify(span.attributes)).not.toContain("undisclosed")
    await generateText({ model, prompt: "disabled tracing", telemetry: providerTelemetry(undefined, "session.llm", {}) })
    expect(exporter.getFinishedSpans().length).toBe(1)
  } finally {
    await provider.shutdown()
  }
})

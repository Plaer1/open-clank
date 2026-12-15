import type { TelemetryOptions } from "ai"
import type { Attributes, Tracer } from "@opentelemetry/api"
import { SpanStatusCode } from "@opentelemetry/api"

export function providerTelemetry(tracer: Tracer | undefined, operation: string, attributes: Attributes): TelemetryOptions {
  const run = <T>(name: string, fields: Attributes, execute: () => PromiseLike<T>) =>
    tracer!.startActiveSpan(name, { attributes: { ...attributes, ...fields } }, async (span) => {
      try {
        return await execute()
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR })
        throw error
      } finally {
        span.end()
      }
    })
  return {
    isEnabled: tracer !== undefined,
    functionId: operation,
    recordInputs: false,
    recordOutputs: false,
    integrations: tracer && {
      executeLanguageModelCall: ({ callId, provider, modelId, execute }) =>
        run(operation, { "ai.call.id": callId, "ai.model.provider": provider, "ai.model.id": modelId }, execute),
      executeTool: ({ callId, toolCallId, toolCall, execute }) =>
        run(operation + ".tool", { "ai.call.id": callId, "ai.tool.call_id": toolCallId, "ai.tool.name": toolCall?.toolName }, execute),
    },
  }
}

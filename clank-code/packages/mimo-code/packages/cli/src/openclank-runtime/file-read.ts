import z from "zod"

export const directFilePath = z.string().min(1).max(1024).refine((value) => !/[\\:\p{Cc}]/u.test(value) &&
  value.split("/").every((segment) => !!segment && segment !== "." && segment !== ".."))

const file_request_id = z.string().regex(/^[a-f0-9]{32}$/)
export const directFileReply = z.union([
  z.strictObject({ file_request_id, text: z.string().refine((text) => Buffer.byteLength(text) <= 16_384), truncated: z.boolean() }),
  z.strictObject({ file_request_id, text: z.null(), error: z.literal("unavailable") }),
])

export type DirectFileReply = z.output<typeof directFileReply>
export type DirectFileReader = (relativePath: string, callID: string, signal?: AbortSignal) => Promise<DirectFileReply>

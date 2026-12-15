import z from "zod"

export const directQuestions = z.array(z.strictObject({
  header: z.string().min(1).max(60),
  question: z.string().min(1).max(1024),
  options: z.array(z.strictObject({
    label: z.string().min(1).max(128),
    description: z.string().max(512),
  })).min(2).max(8),
  multiple: z.boolean().optional(),
})).min(1).max(4)


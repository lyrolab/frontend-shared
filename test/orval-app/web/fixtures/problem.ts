import type { ProblemDto } from "@/api/generated/model"

export const problem = (overrides: Partial<ProblemDto> = {}): ProblemDto => ({
  title: "Not Found",
  status: 404,
  code: "not_found",
  ...overrides,
})

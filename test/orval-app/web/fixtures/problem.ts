import { respond } from "@lyrolab/frontend-shared/orval/testing"

import type { ProblemDto } from "@/api/generated/model"

export const problem = (overrides: Partial<ProblemDto> = {}): ProblemDto => ({
  title: "Not Found",
  status: 404,
  code: "not_found",
  ...overrides,
})

/** How the API refuses a call. */
export const refusal = (status: number, code: string) =>
  respond(status, problem({ status, code }), {
    headers: { "Content-Type": "application/problem+json" },
  })

import { checkAnswers } from "@lyrolab/frontend-shared/orval/contract"
import { setupServer } from "msw/node"
import { afterAll, afterEach, beforeAll } from "vitest"

export const server = setupServer()

beforeAll(() => server.listen({ onUnhandledFrame: "error" }))
afterEach(checkAnswers(server))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

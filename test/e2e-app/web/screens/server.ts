import { http, HttpResponse } from "msw"
import { setupServer } from "msw/node"

export const answerNotes = (body: object, status = 200) =>
  http.get("*/api/notes", () => HttpResponse.json(body, { status }))

export const server = setupServer(answerNotes([]))

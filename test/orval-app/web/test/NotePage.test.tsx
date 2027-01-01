import { nothing, respond } from "@lyrolab/frontend-shared/orval/testing"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"

import {
  getNotesControllerFindMockHandler,
  getNotesControllerRemoveMockHandler,
} from "@/api/generated/notes/notes.msw"
import { NotePage } from "@/notes/NotePage"

import { note } from "../fixtures/note"
import { problem } from "../fixtures/problem"
import { server } from "./server"

afterEach(cleanup)

const open = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <NotePage noteId="note-1" />
    </QueryClientProvider>,
  )

it("shows a note, then deletes it", async () => {
  server.use(
    getNotesControllerFindMockHandler(note({ title: "Call the bank" })),
    getNotesControllerRemoveMockHandler(nothing),
  )
  open()
  expect(
    await screen.findByRole("heading", { name: "Call the bank" }),
  ).toBeDefined()
  fireEvent.click(screen.getByRole("button", { name: "Delete" }))
  expect(await screen.findByText("Deleted.")).toBeDefined()
})

it("says why it could not delete one", async () => {
  server.use(
    getNotesControllerFindMockHandler(note()),
    getNotesControllerRemoveMockHandler(
      respond(409, problem({ status: 409, code: "note_changed" })),
    ),
  )
  open()
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }))
  expect(
    await screen.findByText("Someone else changed this note."),
  ).toBeDefined()
})

it("says that a note is gone", async () => {
  server.use(getNotesControllerFindMockHandler(respond(404, problem())))
  open()
  expect(await screen.findByText("This note is gone.")).toBeDefined()
})

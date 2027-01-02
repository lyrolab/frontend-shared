import { Blob as NodeBlob } from "node:buffer"

import { respond } from "@lyrolab/frontend-shared/orval/testing"
import { expect, it } from "vitest"

import {
  getPicturesControllerReadMockHandler,
  getPicturesControllerWriteMockHandler,
} from "@/api/generated/note-pictures/note-pictures.msw"
import {
  picturesControllerRead,
  picturesControllerWrite,
} from "@/api/generated/note-pictures/note-pictures"
import {
  getNotesControllerRecentMockHandler,
  getNotesControllerFindMockHandler,
} from "@/api/generated/notes/notes.msw"
import {
  notesControllerFind,
  notesControllerRecent,
} from "@/api/generated/notes/notes"

import { note } from "../fixtures/note"
import { server } from "./server"

it("keeps two accounts and a visitor apart when they call at once", async () => {
  server.use(
    getNotesControllerFindMockHandler(({ request }) =>
      note({ title: request.headers.get("Authorization") ?? "nobody" }),
    ),
  )
  const answers = await Promise.all([
    notesControllerFind("note-1", { identity: "staff" }),
    notesControllerFind("note-1", { identity: () => "customer" }),
    notesControllerFind("note-1", { identity: null }),
    notesControllerFind("note-1"),
  ])
  expect(answers.map(({ title }) => title)).toEqual([
    "Bearer staff",
    "Bearer customer",
    "nobody",
    "nobody",
  ])
})

it("reads a picture, and sends one to an address that answers nothing", async () => {
  const sent: string[] = []
  server.use(
    getPicturesControllerReadMockHandler(new NodeBlob(["picture"]) as Blob),
    getPicturesControllerWriteMockHandler(({ request }) => {
      sent.push(request.headers.get("Content-Type") ?? "")
    }),
  )
  const picture = await picturesControllerRead("note-1")
  expect(picture.size).toBe("picture".length)
  await picturesControllerWrite("note-1", { files: [picture] })
  expect(sent[0]).toMatch(/^multipart\/form-data/)
})

it("accepts an answer without a body for one call", async () => {
  server.use(
    getNotesControllerRecentMockHandler(
      respond(304, undefined, { headers: { ETag: '"1"' } }),
    ),
  )
  let etag: unknown
  await notesControllerRecent({
    validateStatus: (status) => status === 304,
    onResponse: ({ headers }) => (etag = headers.etag),
  })
  expect(etag).toBe('"1"')
  await expect(notesControllerRecent()).rejects.toMatchObject({
    response: { status: 304 },
  })
})

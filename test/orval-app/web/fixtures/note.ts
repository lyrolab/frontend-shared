import type { NoteDto } from "@/api/generated/model"

export const note = (overrides: Partial<NoteDto> = {}): NoteDto => ({
  id: "note-1",
  title: "Buy milk",
  status: "draft",
  archivedAt: null,
  author: { id: "ada", name: "Ada" },
  reviewer: null,
  priority: null,
  ...overrides,
})

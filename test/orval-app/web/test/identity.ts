import {
  getNotesControllerFindQueryOptions,
  useNotesControllerFind,
  useNotesControllerRecentSuspense,
  useNotesControllerRemove,
} from "@/api/generated/notes/notes"

// Only the compiler reads this file: a query asked as someone names its own key.

const visitor = { identity: null }
const queryKey = ["visitor", "note-1"]

export const useAccepted = () => [
  useNotesControllerFind("note-1"),
  useNotesControllerFind("note-1", { request: { headers: { "X-Site": "a" } } }),
  useNotesControllerFind("note-1", { request: visitor, query: { queryKey } }),
  useNotesControllerRemove({ request: visitor }),
]

export const useRefused = () => [
  // @ts-expect-error: it names no key
  useNotesControllerFind("note-1", { request: visitor }),
  // @ts-expect-error: it names no key
  useNotesControllerFind("note-1", { request: visitor, query: { retry: 1 } }),
  // @ts-expect-error: it names no key
  useNotesControllerRecentSuspense({ request: visitor }),
  // @ts-expect-error: it names no key
  getNotesControllerFindQueryOptions("note-1", { request: visitor }),
]

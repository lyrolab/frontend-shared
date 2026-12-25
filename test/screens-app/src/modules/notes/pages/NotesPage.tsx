import { useEffect, useState } from "react"
import { Boundary } from "../components/Boundary"
import { ErrorState } from "../components/ErrorState"
import { NoteSheet } from "../components/NoteSheet"
import { Titles } from "../components/Titles"

type State = { notes?: { title: string }[]; failed?: boolean }

export const NotesPage = () => {
  const [state, setState] = useState<State>({})
  const [open, setOpen] = useState(false)
  const [openedAt] = useState(() => new Date().toISOString())
  useEffect(() => {
    fetch("/api/notes")
      .then((response) =>
        response.ok ? response.json() : Promise.reject(new Error("failed")),
      )
      .then((notes: { title: string }[]) => setState({ notes }))
      .catch(() => setState({ failed: true }))
  }, [])
  if (state.failed) return <ErrorState />
  if (!state.notes) return <p aria-busy="true">Loading</p>
  // Without its configuration the page fails, as an app that cannot start does.
  const greeting = (
    window as unknown as { greeting: string }
  ).greeting.toUpperCase()
  const touch = matchMedia("(pointer: coarse)").matches
  const scheme = matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light"
  return (
    <main>
      <h1>{`${sessionStorage.getItem("user") ?? "Visitor"} on ${location.host}`}</h1>
      <p>{greeting}</p>
      <p>{touch ? "Touch" : "Mouse"}</p>
      <p>{`${scheme}, stored: ${localStorage.getItem("theme") ?? "none"}`}</p>
      <p>{openedAt}</p>
      <Boundary>
        <Titles notes={state.notes} />
      </Boundary>
      <p>{import.meta.env.DEV ? "Development" : "Production"}</p>
      <p>{document.cookie || "No cookie"}</p>
      <button type="button" onClick={() => setOpen(true)}>
        New note
      </button>
      {open && <NoteSheet />}
    </main>
  )
}

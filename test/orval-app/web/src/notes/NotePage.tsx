import {
  useNotesControllerFind,
  useNotesControllerRemove,
} from "@/api/generated/notes/notes"

export const NotePage = ({ noteId }: { noteId: string }) => {
  const note = useNotesControllerFind(noteId)
  const remove = useNotesControllerRemove()
  if (note.error?.response?.status === 404) return <p>This note is gone.</p>
  if (!note.data) return <p>Loading</p>
  return (
    <>
      <h1>{note.data.title}</h1>
      <button onClick={() => remove.mutate({ noteId })}>Delete</button>
      {remove.isSuccess && <p>Deleted.</p>}
      {remove.isError && <p>Someone else changed this note.</p>}
    </>
  )
}

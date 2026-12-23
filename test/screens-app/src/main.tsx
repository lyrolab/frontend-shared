import { createRoot } from "react-dom/client"
import { LabPage } from "./modules/notes/pages/LabPage"
import { NotesPage } from "./modules/notes/pages/NotesPage"

const root = document.getElementById("root")
if (root)
  createRoot(root).render(
    location.pathname.startsWith("/lab/") ? (
      <LabPage name={location.pathname.slice(5)} />
    ) : (
      <NotesPage />
    ),
  )

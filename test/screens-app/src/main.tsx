import { createRoot } from "react-dom/client"
import { DocumentPage } from "./modules/notes/pages/DocumentPage"
import { LabPage } from "./modules/notes/pages/LabPage"
import { NotesPage } from "./modules/notes/pages/NotesPage"

const root = document.getElementById("root")
if (location.pathname === "/document")
  createRoot(document).render(<DocumentPage />)
else if (root)
  createRoot(root).render(
    location.pathname.startsWith("/lab/") ? (
      <LabPage name={location.pathname.slice(5)} />
    ) : (
      <NotesPage />
    ),
  )

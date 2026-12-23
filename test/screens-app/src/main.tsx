import { createRoot } from "react-dom/client"
import { NotesPage } from "./modules/notes/pages/NotesPage"

const root = document.getElementById("root")
if (root) createRoot(root).render(<NotesPage />)

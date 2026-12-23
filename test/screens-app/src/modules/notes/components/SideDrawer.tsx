import { createPortal } from "react-dom"

/** Has no role: only its portal tells it is on top of the page. */
export const SideDrawer = ({ open }: { open: boolean }) =>
  createPortal(
    <div
      style={{
        position: "fixed",
        inset: 0,
        opacity: open ? 1 : 0,
        pointerEvents: open ? "auto" : "none",
      }}
    >
      Filters
    </div>,
    document.body,
  )

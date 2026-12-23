/** Mounted closed, slid out of the screen, and never opened. */
export const LateModal = () => (
  <div
    role="dialog"
    aria-label="Later"
    style={{ position: "fixed", inset: 0, transform: "translateY(100%)" }}
  >
    <div style={{ height: 9000, overflowY: "auto" }}>Later</div>
  </div>
)

/** Its own box is empty, around a panel placed on the screen, and its text scrolls. */
export const AskDialog = () => (
  <div role="alertdialog" aria-label="Remove?">
    <div
      style={{ position: "fixed", inset: 40, height: 300, overflowY: "auto" }}
    >
      <p style={{ height: 1000 }}>Remove everything?</p>
    </div>
  </div>
)

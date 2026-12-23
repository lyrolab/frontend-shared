/** Mounted closed under the button that opens it, and never opened. */
export const ActionMenu = () => (
  <div>
    <button type="button">Actions</button>
    <ul role="menu" style={{ visibility: "hidden", position: "absolute" }}>
      <li role="menuitem">Remove</li>
    </ul>
  </div>
)

/** Mounted closed, folded to nothing around its links, and never opened. */
export const FoldedMenu = () => (
  <div style={{ height: 40, overflowY: "auto" }}>
    <div style={{ maxHeight: 0, overflow: "hidden" }}>
      <nav>
        <a href="/archive">Archive</a>
      </nav>
    </div>
  </div>
)

/** Loaders that stay mounted once the page has loaded, each hidden in its own way. */
export const HiddenLoaders = () => (
  <>
    <div style={{ visibility: "hidden" }}>
      <div role="progressbar" style={{ width: 20, height: 20 }} />
    </div>
    <div style={{ opacity: 0 }}>
      <div role="progressbar" style={{ width: 20, height: 20 }} />
    </div>
    <div style={{ height: 0, overflow: "hidden" }}>
      <p aria-busy="true">Loading the archive</p>
    </div>
    <p aria-busy="true" hidden>
      Loading the drafts
    </p>
  </>
)

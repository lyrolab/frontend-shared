/** Never stops turning, though no call is on its way. */
export const StuckSpinner = () => (
  <div role="status">
    <style>{"@keyframes turn { to { rotate: 360deg } }"}</style>
    <div
      role="progressbar"
      aria-label="Loading"
      style={{
        width: 20,
        height: 20,
        background: "navy",
        animation: "turn 1s linear infinite",
      }}
    />
    Loading your notes
  </div>
)

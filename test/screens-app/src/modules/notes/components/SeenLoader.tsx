import { useEffect, useState } from "react"

const LOADERS = {
  pseudo: (
    <div aria-busy="true" className="turning" style={{ height: 0 }}>
      <style>{`
        .turning::before { content: ""; position: absolute; width: 20px; height: 20px; background: navy }
      `}</style>
    </div>
  ),
  line: (
    <svg width="100" height="20">
      <line
        role="progressbar"
        x1="0"
        x2="100"
        y1="10"
        y2="10"
        stroke="navy"
        strokeWidth="4"
      />
    </svg>
  ),
  contents: (
    <div aria-busy="true" style={{ display: "contents" }}>
      Loading your notes
    </div>
  ),
  late: (
    <p
      aria-busy="true"
      style={{ opacity: 0, animation: "appear 200ms 3s forwards" }}
    >
      <style>{"@keyframes appear { to { opacity: 1 } }"}</style>
      Loading your notes
    </p>
  ),
  border: (
    <div
      role="progressbar"
      style={{ height: 0, overflow: "hidden", borderTop: "6px solid navy" }}
    />
  ),
  opening: (
    <div
      style={{
        display: "grid",
        gridTemplateRows: "0fr",
        animation: "open 200ms 3s forwards",
      }}
    >
      <style>{"@keyframes open { to { grid-template-rows: 1fr } }"}</style>
      <div style={{ minHeight: 0, overflow: "hidden" }}>
        <p aria-busy="true">Loading your notes</p>
      </div>
    </div>
  ),
}

/** A loader a person sees and a measure of its box may not, then what it was there for. */
export const SeenLoader = ({ kind }: { kind: string }) => {
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    // Longer than the timers a capture waits for: only the loader says that the page is not over.
    const timer = setTimeout(() => setLoaded(true), 5000)
    return () => clearTimeout(timer)
  }, [])
  return loaded ? <p>All your notes</p> : LOADERS[kind as keyof typeof LOADERS]
}

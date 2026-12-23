import { useEffect, useState } from "react"

/** Says nothing of loading but its class, and waits before it shows. */
export const LateSkeleton = () => {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 1000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div
      className="skeleton"
      style={{ visibility: shown ? "visible" : "hidden" }}
    >
      Any moment now
    </div>
  )
}

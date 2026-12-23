import { useEffect, useRef } from "react"

/** Moves for `until` milliseconds without a timer or a change in the length of the page. */
export const MovingBar = ({ until }: { until: number }) => {
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const start = performance.now()
    let frame = 0
    const move = () => {
      const now = performance.now() - start
      const at = now < until ? 100 + (Math.floor(now / 5) % 100) : 200
      if (bar.current) bar.current.style.transform = `translateX(${at}px)`
      if (now < until) frame = requestAnimationFrame(move)
    }
    move()
    return () => cancelAnimationFrame(frame)
  }, [until])
  return <div ref={bar} style={{ width: 40, height: 40, background: "teal" }} />
}

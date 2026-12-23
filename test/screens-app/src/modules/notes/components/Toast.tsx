import { useState } from "react"

/** Closes when its bar has run out, which a screenshot brings forward. */
export const Toast = ({ beside }: { beside: boolean }) => {
  const [open, setOpen] = useState(true)
  if (!open) return null
  return (
    <div role={beside ? undefined : "status"}>
      <style>{"@keyframes run-out { to { width: 0 } }"}</style>
      <p role={beside ? "alert" : undefined}>Note saved</p>
      <div
        role="progressbar"
        aria-label="Time left"
        onAnimationEnd={() => setOpen(false)}
        style={{
          width: 200,
          height: 4,
          background: "green",
          animation: "run-out 6s linear forwards",
        }}
      />
    </div>
  )
}

import { useEffect, useRef, useState } from "react"

/** Opens on a long press, and closes on a click anywhere. */
export const HeldMenu = () => {
  const [open, setOpen] = useState(false)
  const timer = useRef(0)
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    document.addEventListener("click", close)
    return () => document.removeEventListener("click", close)
  }, [open])
  return (
    <div>
      <p
        onTouchStart={() => {
          timer.current = window.setTimeout(() => setOpen(true), 500)
        }}
        onTouchEnd={(event) => {
          event.stopPropagation()
          event.nativeEvent.stopImmediatePropagation()
          clearTimeout(timer.current)
        }}
      >
        Hold here
      </p>
      {open && <div role="menu">Held menu</div>}
    </div>
  )
}

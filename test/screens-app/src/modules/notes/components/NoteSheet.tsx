import { useEffect, useState } from "react"

/** Shows its hint after a debounce that compares times, which a capture must wait for. */
export const NoteSheet = () => {
  const [hint, setHint] = useState("")
  useEffect(() => {
    const asked = Date.now()
    let timer = 0
    const show = () => {
      if (Date.now() - asked >= 700) setHint("Late hint")
      else timer = window.setTimeout(show, 700)
    }
    show()
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="dialog" aria-label="New note">
      <label>
        <input type="checkbox" style={{ opacity: 0 }} /> Private
      </label>
      <p>{hint}</p>
    </div>
  )
}

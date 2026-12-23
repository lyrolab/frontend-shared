import { useEffect, useRef } from "react"

export const PlainModal = () => {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  return <dialog ref={dialog}>A native dialog</dialog>
}

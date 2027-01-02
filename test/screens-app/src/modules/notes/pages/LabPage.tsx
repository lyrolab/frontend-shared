import { useEffect, useState } from "react"
import { ActionMenu } from "../components/ActionMenu"
import { AskDialog } from "../components/AskDialog"
import { Carousel } from "../components/Carousel"
import { FoldedMenu } from "../components/FoldedMenu"
import { FooterMenu } from "../components/FooterMenu"
import { HeldMenu } from "../components/HeldMenu"
import { HiddenLoaders } from "../components/HiddenLoaders"
import { LateModal } from "../components/LateModal"
import { LateSkeleton } from "../components/LateSkeleton"
import { MovingBar } from "../components/MovingBar"
import { PlainModal } from "../components/PlainModal"
import { SeenLoader } from "../components/SeenLoader"
import { SideDrawer } from "../components/SideDrawer"
import { StuckSpinner } from "../components/StuckSpinner"
import { Toast } from "../components/Toast"

/** What a library or a browser does that a capture must not trip on, one at a time. */
export const LabPage = ({ name }: { name: string }) => {
  const [drawn] = useState(() => Math.random())
  const [scrolled, setScrolled] = useState(0)
  useEffect(() => {
    if (name !== "scroll") return
    window.scrollTo({ top: 1500, behavior: "smooth" })
    requestAnimationFrame(() => setScrolled(scrollY))
  }, [name])
  return (
    <main style={{ height: name === "scroll" ? 4000 : undefined }}>
      <h1>{`Drawn ${drawn}`}</h1>
      <p>{`Scrolled to ${scrolled}`}</p>
      <ActionMenu />
      <LateModal />
      <FoldedMenu />
      <SideDrawer open={name === "drawer"} />
      {name === "ask" && <AskDialog />}
      {name === "plain" && <PlainModal />}
      {name === "carousel" && <Carousel />}
      {name === "held" && <HeldMenu />}
      {name === "loaded" && <HiddenLoaders />}
      {name.startsWith("seen-") && <SeenLoader kind={name.slice(5)} />}
      {name === "skeleton" && <LateSkeleton />}
      {name.startsWith("toast") && <Toast beside={name === "toast-beside"} />}
      {name === "stuck" && <StuckSpinner />}
      {name === "footer" && <FooterMenu />}
      {name === "moving" && <MovingBar until={600} />}
      {name === "moved" && <MovingBar until={0} />}
      {name === "restless" && <MovingBar until={Infinity} />}
    </main>
  )
}

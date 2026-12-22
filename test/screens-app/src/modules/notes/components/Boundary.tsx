import { Component, type ReactNode } from "react"

export class Boundary extends Component<{ children: ReactNode }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override render() {
    return this.state.failed ? (
      <p>Something is missing here</p>
    ) : (
      this.props.children
    )
  }
}

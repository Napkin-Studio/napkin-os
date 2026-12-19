// A guard round the Set room (like campaign/ArtDirectorBoundary.tsx): if the room throws while drawing, the person sees
// what went wrong and a way back to the canvas instead of an empty page, and the error goes to the relay's log.

import { Component, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { LogEntry } from '../contracts/types'

interface Props {
  children: ReactNode
  report(entry: LogEntry): Promise<unknown>
  onBack(): void
}

export class SetBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('The Set room could not draw', error, info.componentStack)
    const stack = `${error.stack ?? ''}\n--- components ---${info.componentStack ?? ''}`.slice(0, 4000)
    void this.props.report({
      level: 'error', message: `Set room could not draw: ${error.message}`.slice(0, 2000), stack,
      browser: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 300) : undefined,
    }).catch(() => undefined)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return createPortal(
      <div className="ov setroom setroom-failed" role="alertdialog" aria-label="The set could not open">
        <div className="set-failbox pt-panel">
          <b>This set could not open</b>
          <p>Something in it stopped the room drawing. Nothing was lost or changed. The error has been sent so it can be fixed.</p>
          <p className="pt-mono set-failmsg">{error.message}</p>
          <div className="set-failacts">
            <button type="button" className="btn sm primary" onClick={() => { this.setState({ error: null }); this.props.onBack() }}>Back to the canvas</button>
            <button type="button" className="btn sm" onClick={() => this.setState({ error: null })}>Try again</button>
          </div>
        </div>
      </div>,
      document.body,
    )
  }
}

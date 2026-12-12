// A guard round the Art Director screen and its image editor (features/art-director.clan, UAT 2026-12-06: the screen
// came up blank in one browser and nothing said why). If either throws while drawing, the person sees what went wrong
// and a way back to the canvas instead of an empty page, and the error goes to the relay's log so it can be read there.

import { Component, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { LogEntry } from '../contracts/types'

interface Props {
  children: ReactNode
  /** Sends the error to the relay's log (HttpRelay.log); never throws. */
  report(entry: LogEntry): Promise<unknown>
  onBack(): void
  /** What was open, for the log line. */
  what: string
}

export class ArtDirectorBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('Art Director could not draw', error, info.componentStack)
    const stack = `${error.stack ?? ''}\n--- components ---${info.componentStack ?? ''}`.slice(0, 4000)
    void this.props.report({
      level: 'error', message: `Art Director (${this.props.what}) could not draw: ${error.message}`.slice(0, 2000), stack,
      browser: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 300) : undefined,
    }).catch(() => undefined)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return createPortal(
      <div className="ov artdir artdir-failed" role="alertdialog" aria-label="Art Director could not open">
        <div className="artdir-failbox pt-panel">
          <b>Art Director could not open this</b>
          <p>Something in this project stopped the screen drawing. Nothing was lost or changed. The error has been sent so it can be fixed.</p>
          <p className="pt-mono artdir-failmsg">{error.message}</p>
          <div className="artdir-acts">
            <button type="button" className="btn sm primary" onClick={() => { this.setState({ error: null }); this.props.onBack() }}>Back to the canvas</button>
            <button type="button" className="btn sm" onClick={() => this.setState({ error: null })}>Try again</button>
          </div>
        </div>
      </div>,
      document.body,
    )
  }
}

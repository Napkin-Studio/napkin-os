// A guard round the Set room (like campaign/ArtDirectorBoundary.tsx): if the room throws while drawing, the person sees
// what went wrong and a way back to the canvas instead of an empty page, and the error goes to the relay's log. Inside
// it, ViewBoundary holds one view (the plan or 3D view, look-through), so a view that stops leaves the room working.

import { Component, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { reportFailure, type Report } from './report'

interface Props {
  children: ReactNode
  report: Report
  onBack(): void
}

export class SetBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    reportFailure(this.props.report, 'Set room could not draw', error, info.componentStack)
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

interface ViewProps {
  children: ReactNode
  /** What stopped, for the log ("The orbit view"). */
  what: string
  report: Report
  /** The way back, beside Try again. */
  back?: { label: string; go(): void }
}

/** Round one view of the room: a view that throws says so where it was, and the panels round it keep working. */
export class ViewBoundary extends Component<ViewProps, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    reportFailure(this.props.report, `${this.props.what} stopped`, error, info.componentStack)
  }

  render() {
    if (!this.state.failed) return this.props.children
    const { back } = this.props
    return (
      <div className="sv-failed" data-view-failed="">
        <div className="set-failbox pt-panel" role="alert">
          <b>This view stopped working</b>
          <p>Your set and shots are safe. We have been told what went wrong. If it happens again, reload the page.</p>
          <div className="set-failacts">
            <button type="button" className="btn sm primary" onClick={() => this.setState({ failed: false })}>Try again</button>
            {back && <button type="button" className="btn sm" onClick={() => { this.setState({ failed: false }); back.go() }}>{back.label}</button>}
          </div>
        </div>
      </div>
    )
  }
}

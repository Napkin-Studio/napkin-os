// CanvasChrome on our own engine (features/production-ui.clan): the bar's tools
// map onto the engine's (select, hand, pen and eraser, the sketch area tool,
// canvas-edit-tools, and text, canvas-text; the Picture tool is the node layer's), zoom
// keeps the middle of the view still, and fit uses the adapter's own fit.

import { fitView, nextZoom, scrollForZoom, type CanvasChrome, type ChromeTool } from '../../chrome/controls'
import type { OwnAdapter } from './adapter'
import { canvasActions } from '../../chrome/actions'
import { areaRatio } from '../../core/sketchCopy'
import { boxColumn, fitTargets } from '../../chrome/boxColumn'

const TO_ENGINE: Partial<Record<ChromeTool, string>> = { select: 'selection', hand: 'hand', pen: 'freedraw', eraser: 'eraser', sketch: 'sketch', text: 'text' }
// The highlighter is the pen's other mode (the pen's options), so the pen stays lit.
const FROM_ENGINE: Record<string, ChromeTool> = { selection: 'select', hand: 'hand', freedraw: 'pen', pen: 'pen', highlighter: 'pen', eraser: 'eraser', sketch: 'sketch', text: 'text' }

export function ownChrome(a: OwnAdapter): CanvasChrome {
  const size = () => {
    const b = a.visibleBounds()
    const z = a.view().zoom
    return { w: (b.maxX - b.minX) * z, h: (b.maxY - b.minY) * z }
  }
  return {
    tool: () => {
      const t = a.activeTool()
      return t.type === 'native' ? FROM_ENGINE[t.id] ?? null : null
    },
    // The Picture tool is the node layer's (canvas/nodes/pictures.ts): a file picker, then the pictures in view.
    // The engine's own sketch tool takes the next area's ratio when it has one (features/canvas-edit-tools.clan).
    setSketchRatio: (r) => a.setSketchRatio(r),
    supports: (t) => !!TO_ENGINE[t] || (t === 'image' && canvasActions.canPicture()),
    setTool: (t) => {
      if (t === 'image') {
        canvasActions.picture()
        return
      }
      const id = TO_ENGINE[t]
      if (id) a.setActiveTool({ type: 'native', id })
    },
    setPen: (p) => a.setPen(p),
    setText: (look) => a.setTextLook(look),
    selectedText: () => a.selectedText(),
    styleText: (change) => a.styleText(change),
    selectedSketch: () => {
      const e = a.selectedSketchArea()
      return e ? { id: e.id, ratio: areaRatio(e) } : null
    },
    copySketch: (r) => !!a.copySketchArea(r),
    showAllLinks: (on) => a.showAllLinks(on),
    allLinksShown: () => a.allLinksShown(),
    zoom: () => a.view().zoom,
    zoomBy: (step) => {
      const v = a.view()
      const to = nextZoom(v.zoom, step)
      const { w, h } = size()
      a.setViewport({ zoom: to, scrollX: scrollForZoom(v.scrollX, w, v.zoom, to), scrollY: scrollForZoom(v.scrollY, h, v.zoom, to) })
    },
    fitAll: () => {
      const els = fitTargets(a.elements())
      // Never past 100% (UAT round 4 F18: one Brief card filled the view at 432%, and the next sketch area landed under it).
      // Clear of the docked run box while one is open (canvas v2): the work frames left of it.
      if (els.length) a.fit(els, { zoomFactor: 0.9, animate: false, maxZoom: 1, clear: { left: boxColumn.left(), right: boxColumn.get() } })
    },
    fitRect: (r) => {
      const { w, h } = size()
      a.setViewport(fitView(r, w, h))
    },
    onChange: (cb) => {
      let last = ''
      return a.onChange(() => {
        const t = a.activeTool()
        const txt = a.selectedText()
        const sig = `${t.type}:${t.id}|${a.allLinksShown() ? 1 : 0}|${a.view().zoom}|${a.selectedSketchArea()?.id ?? ''}|${txt ? `${txt.size}:${txt.color}` : ''}`
        if (sig !== last) {
          last = sig
          cb()
        }
      })
    },
  }
}

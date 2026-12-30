// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { useEffect, useState } from 'react'
import type { Size } from './place'

/** The window's size, followed as it changes. */
export function useViewport(initial: Size = { w: 1280, h: 800 }): Size {
  const [v, setV] = useState<Size>(() => (typeof window === 'undefined' ? initial : { w: window.innerWidth, h: window.innerHeight }))
  useEffect(() => {
    const f = () => setV(p => (p.w === window.innerWidth && p.h === window.innerHeight ? p : { w: window.innerWidth, h: window.innerHeight }))
    f()
    window.addEventListener('resize', f)
    return () => window.removeEventListener('resize', f)
  }, [])
  return v
}

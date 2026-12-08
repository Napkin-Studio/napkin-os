// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// `handoff-changed` on the agency's stream (napkin-web handoff.rs): ids only. The landing
// reads the listing again at once when one arrives, so "Assigned to me" shows within the
// event rather than the next poll. Signed out there is no stream: the first listing after
// sign-in carries it. Off the server, and where there is no EventSource (tests), nothing.

import { useEffect, useRef } from 'react'
import { hasServer, host } from '../../host'

export function useHandoffChanged(onChange: () => void, enabled = true): void {
  const latest = useRef(onChange)
  useEffect(() => { latest.current = onChange }, [onChange])
  useEffect(() => {
    if (!enabled || !hasServer || typeof EventSource === 'undefined') return
    let off: (() => void) | null = null
    let gone = false
    host.on('handoff-changed', () => latest.current())
      .then(u => { if (gone) u(); else off = u }, () => {})
    return () => { gone = true; off?.() }
  }, [enabled])
}

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The notice across the top when an agency has used most, or all, of its monthly
// AI allowance (features/spend-caps.clan). It wears the shell's banner
// (chrome.css .ch-banner); "nearly" is quiet and can be closed for the session,
// "used up" is clear and stays. Never money.

import { useCallback, useEffect, useState } from 'react'
import { fetchAllowance } from '../host/http'
import {
  ALLOWANCE_EVENT, ALLOWANCE_EVERY_MS, allowanceNotice, dismissNear, nearDismissed, type Allowance,
} from '../shell/allowance'

/** What is drawn for a standing; nothing for none/ok, or for a closed "nearly". */
export function AllowanceNoticeView({ allowance, dismissed = false, onDismiss }: { allowance: Allowance | null; dismissed?: boolean; onDismiss?: () => void }) {
  const n = allowanceNotice(allowance)
  if (!n || (n.tone === 'near' && dismissed)) return null
  return (
    <div className={`ch-banner ch-banner-${n.tone}`} role={n.tone === 'reached' ? 'alert' : 'status'} data-testid="allowance-notice" data-allowance={n.tone}>
      <span className="ch-banner-dot" aria-hidden />
      <span className="ch-banner-text">{n.text}</span>
      {n.tone === 'near' && <button className="ch-btn ch-btn-quiet" onClick={onDismiss}>Dismiss</button>}
    </div>
  )
}

/** Reads the standing when someone is signed in, every five minutes, and when a start is refused at the cap. */
export default function AllowanceNotice({ user }: { user: string | null }) {
  const [allowance, setAllowance] = useState<Allowance | null>(null)
  const [dismissed, setDismissed] = useState(nearDismissed)

  const read = useCallback(() => { void fetchAllowance().then(setAllowance) }, [])

  useEffect(() => {
    if (!user) return
    read()
    const timer = window.setInterval(read, ALLOWANCE_EVERY_MS)
    window.addEventListener(ALLOWANCE_EVENT, read)
    return () => { window.clearInterval(timer); window.removeEventListener(ALLOWANCE_EVENT, read) }
  }, [user, read])

  if (!user) return null
  return <AllowanceNoticeView allowance={allowance} dismissed={dismissed} onDismiss={() => { dismissNear(); setDismissed(true) }} />
}

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Whether the Decisions panel reads the story: `/api/session` says
// `decisions_story` when the server's flag is on (features/decisions-panel-plain.clan).
// Off until the answer comes, and off wherever there is no server.

import { useEffect, useState } from 'react'
import { sessionReply } from '../../../host/session'

export function useStoryFlag(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let live = true
    sessionReply().then(r => {
      const body = r.body as { decisions_story?: unknown } | undefined
      if (live && r.ok && body?.decisions_story === true) setOn(true)
    }, () => {})
    return () => { live = false }
  }, [])
  return on
}

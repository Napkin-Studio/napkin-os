// The Set engine for a component (loaded once by dynamic import), and the person's auto-pin setting.

import { useEffect, useState } from 'react'
import { boothKey } from '../ui/booth/state'
import { loadSetEngine, type SetEngine } from './engine'

/** Whether auto-pin is on for this person (owner O7: on by default). */
export const autoPinOn = (prefs: Record<string, 'off'> | undefined, participantId: string | undefined) => prefs?.[boothKey(participantId)] !== 'off'

export function useSetEngine(): SetEngine | null {
  const [engine, setEngine] = useState<SetEngine | null>(null)
  useEffect(() => {
    let alive = true
    loadSetEngine().then((e) => alive && setEngine(e)).catch((e) => console.error('the Set engine could not load', e))
    return () => { alive = false }
  }, [])
  return engine
}


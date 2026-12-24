// Render ad's send (the Edit room's main action, and Retry after a failed mix): the compiled plan to stitch's timeline mode.

import type { ProductionDocument } from '../contracts/types'
import { filmMix, withoutMixedTracks } from '../audio/filmSound'
import { mixInput } from '../audio/send'
import { assetRef, logoRef } from '../jobs/assets'
import { mediaRef } from '../jobs/mediaRef'
import type { JobRunner } from '../jobs/runner'
import type { Relay } from '../relay'
import type { RoomData } from './Rooms'
import { renderPlan, type Plan } from './timelineModel'

/** Send the compiled plan to stitch's timeline mode (`sound`: flags.sound is on, so a film with sound of its own goes with
 *  its mix; without one the job is what it always was) (Render ad, and Retry after a failed mix): each clip and the logo
 *  named for the relay, each track's audio file as it is (jobs/mediaRef). */
export async function sendRender(relay: Relay, runner: JobRunner, doc: ProductionDocument, data: RoomData, full: Plan, sound = false): Promise<string> {
  const mix = sound ? filmMix(doc, data.videoId) : null
  const plan = withoutMixedTracks(full, mix)
  const timeline = await renderPlan(plan, (sha) => assetRef(relay, sha, doc), (sha) => logoRef(relay, sha, doc), (sha) => mediaRef(relay, sha, doc))
  const parents = [...new Set(plan.clips.map((c) => (c.generation_id ? doc.generations[c.generation_id]?.job_id : undefined)).filter((x): x is string => !!x))]
  return runner.submit('stitch', { timeline, ratio: data.ratio as never, ...(mix ? { mix: await mixInput(relay, doc, mix) } : {}) }, parents, { for: 'stitch', videoId: data.videoId })
}


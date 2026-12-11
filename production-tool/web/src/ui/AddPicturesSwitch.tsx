// "Claude may add pictures" (features/pt-link-anything.clan; the owner's manual mode, 2026-12-10): one switch per person,
// kept with the app's choices (doc/ui.ts AppUi mayAddPictures), on unless turned off. On, a job may offer Claude pictures
// nobody asked for (a storyboard's other references, a linked Film's chosen frames), and Claude adds only those it has a
// reason for, which History shows. Off, a job sends only what the person named, linked or said. The switch is the Reduce
// motion switch's (.pt-switch); it waits while a send is under way, so the send in flight is the one its words describe.

import { useServices, useUi } from '../app/context'
import { mayOfferPictures } from '../jobs/select'

export const ADD_PICTURES = 'Claude may add pictures'

export function AddPicturesSwitch({ busy = false }: { busy?: boolean }) {
  const ui = useUi()
  const { ui: store } = useServices()
  const on = mayOfferPictures(ui)
  const why = busy ? 'Sending: change it for the next one' : on ? 'Turn off to send only what you named, linked or said' : 'Turn on to let Claude add a picture it has a reason for'
  return (
    <div className="tray-switch">
      <span className="tray-switch-words">
        <b id="add-pictures-label">{ADD_PICTURES}</b>
        <small>{on ? 'It adds a linked picture only with a reason, shown in History.' : 'Off: only what you named, linked or said goes.'}</small>
      </span>
      <button type="button" role="switch" className="pt-switch" aria-checked={on} aria-labelledby="add-pictures-label" disabled={busy} title={why}
        onClick={() => store.update((u) => { u.mayAddPictures = on ? false : undefined }, 'add pictures')} />
    </div>
  )
}

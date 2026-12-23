// What a sound put in the ad is, and when it plays (features/audio-inputs.clan): the person's own words, asked for as they
// choose "Put it in the ad" and changed later in the file's panel. Claude places the sound by them; it is never made again.

import { useId, useState } from 'react'

/** The most the contract keeps (document.schema link.about). */
const ABOUT_MAX = 400

/** `into`: the kind of node it goes into, for what happens when nothing is said. */
export function AskAbout({ into, value = '', busy = false, yes = 'Put it in', onPut, onBack }: {
  into: string | undefined; value?: string; busy?: boolean; yes?: string; onPut: (about: string) => void; onBack: () => void
}) {
  const [text, setText] = useState(value)
  const id = useId()
  return (
    <form className="mf-about" onSubmit={(e) => { e.preventDefault(); onPut(text.trim()) }}>
      <label htmlFor={id}>What is it, and when does it play?</label>
      <textarea id={id} rows={2} autoFocus maxLength={ABOUT_MAX} value={text} placeholder="Our lid click, on the last shot" onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onPut(text.trim()) } }} />
      <small>{into === 'video' || into === 'radio' ? 'Claude places it when you plan the sound. Say nothing and it plays under the whole ad, from the start.' : 'The script and the shots are planned around it. Say nothing and the film is timed to its length.'}</small>
      <div className="row">
        <button type="button" className="btn sm ghost" disabled={busy} onClick={onBack}>Back</button>
        <button type="submit" className="btn sm dark" disabled={busy} aria-busy={busy}>{busy ? 'Saving…' : yes}</button>
      </div>
    </form>
  )
}

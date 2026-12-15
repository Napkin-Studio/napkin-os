// Portals in the Production Tool (features/os-bar-portals.clan; docs/os-frame/BUILD-PLAN.md §2.6): the shell's own
// panel (app/src/frame), fed with what the tool knows of the film. What was Continue in › is here: Make › Deck (the
// deck is made from the server's copy, so the film is saved first, then Napkin opens it) and Link a brief…
// (Assets › From Napkin, where the agency's briefs are). Full history is the film's Decisions drawer.
// Made from and Made into are the host's own answers for the film's library document (./lineage.ts): the source
// opens in Napkin; it is not taken from here (the film keeps its own copy: a Brief node says "Brief changed").

import { useContext, useEffect, useRef, useState } from 'react'
import { PortalsPanel } from '@napkin/app/frame/Portals'
import { portalsOf } from '@napkin/app/frame/portalsModel'
import { RouterContext, useServices, useShell } from '../../app/context'
import { deckOffered, newDeckFromProject, SpinoffError } from '../../projects/spinoff'
import { useSave } from '../useSave'
import { usePanels } from '../chrome/panels'
import { Float } from '../Float'
import { DeepO } from './look'
import { useLineage } from './frameData'
import { pageBriefSource } from '../../brief/os'
import { openInNapkin } from './openInNapkin'

const DECK = 'ie.napkin.deck-maker'

export function FramePortals() {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const { ui, project } = useServices()
  const shell = useShell()
  const router = useContext(RouterContext)
  const panels = usePanels()
  const saving = useSave()
  // A deck is made in Napkin, so only where this page is served by it (the relay-only dev stack has no shell).
  const [deckOn, setDeckOn] = useState(false)
  useEffect(() => {
    let live = true
    deckOffered().then((on) => { if (live) setDeckOn(on) }, () => {})
    return () => { live = false }
  }, [])
  const makeDeck = async () => {
    // The deck is made from the relay's copy, so the project is saved first: what was just changed goes too.
    if (!(await saving.save())) { shell.say('The project could not be saved, so the deck was not made. Try again.'); return }
    try {
      window.location.assign((await newDeckFromProject(project.id)).url)
    } catch (e) {
      shell.say(e instanceof SpinoffError ? e.message : 'The deck could not be made. Try again.')
    }
  }
  const linkBrief = () => {
    // The Brief node goes on the canvas: an editor or a room goes back to it first.
    if (router?.get().kind === 'script') router.leave()
    ui.update((u) => { u.stage = 'character' }, 'stage')
    panels.openAssets('napkin')
  }
  const lineage = useLineage()
  const portals = portalsOf({
    tool: 'prod',
    locked: false,
    source: lineage?.source ?? null,
    linked: lineage?.linked ?? [],
    madeInto: lineage?.madeInto ?? [],
    onOpen: (path) => openInNapkin(pageBriefSource().openUrl(path)),
    targets: deckOn && saving.can ? [{ appId: DECK, name: 'Deck Maker' }] : [],
    onMake: (appId) => { if (appId === DECK) void makeDeck() },
    onLinkList: linkBrief,
    linkNoun: 'brief',
    linkHint: 'From Brief Maker, in Assets › From Napkin',
    onHistory: () => { if (!panels.history) panels.toggle('history') },
  })
  return (
    <>
      <button ref={ref} type="button" className="fr-pv" data-testid="portals" data-tour="prod.portals" aria-haspopup="menu" aria-expanded={open}
        title="Where it came from, what was made from it, and what it can become" onClick={() => setOpen(!open)}>
        <DeepO size={14} state="awake" />{portals.label}
      </button>
      <Float anchor={ref} open={open} onClose={() => setOpen(false)} align="end" role="menu" label="Portals" className="fr-pop pt-portals">
        <div data-tour="prod.portals-menu"><PortalsPanel portals={portals} close={() => setOpen(false)} linkTour="prod.link-brief" /></div>
      </Float>
    </>
  )
}

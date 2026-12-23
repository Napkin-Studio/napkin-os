// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours (features/guided-tours.clan): the words are the owner's approved mock, word for word.
import type { Tour } from '../types'
import { B, R, SHARE, frame, hook, newDoc, page, tid } from './at'
export const ideation: Tour = { id: 'ideation', name: 'Ideation', quick: [
  { id: 'new', title: 'Start a board', text: 'Click + New board. Once it’s open, link your brief or research from Portals (top bar) so ideas build on it.', target: page(newDoc('ideation')), still: 't-ideation-list', r: R(647, 322, 273, 146), b: B(289, 322) },
  { id: 'capture', title: 'Capture the room', text: 'Type every idea as it’s said and press Enter. Idea ▾ marks it as an idea, question, line, execution or reference. Pick who’s speaking first, and each card is credited.', target: frame(hook('ideation.capture')), still: 'i-board', r: R(72, 696, 820, 52), b: B(910, 545) },
  { id: 'push', title: 'Push an idea', text: 'Click a card. Say where it should go and press Ask an agent, or use a shortcut: Same way (more like it), Opposite (flip it), Next door (a neighbouring idea), Challenge (pressure-test it).', target: frame(hook('ideation.card-actions')), still: 'i-card', r: R(976, 560, 292, 232), b: B(618, 545) },
  { id: 'combine', title: 'Combine and group', text: 'Shift-click several cards to combine them, or make them a new territory. Drag cards between territories. Undo is at the top.', target: frame(hook('ideation.multi')), still: 'i-multi', r: R(976, 160, 292, 590), b: B(618, 160) },
  { id: 'campaigns', title: 'Next step: campaigns', text: 'Three steps across the top: Board, Campaigns, Greenlight. Open the campaigns builds a campaign route from each territory. Find where the board is thin suggests directions the room missed.', target: frame(hook('ideation.next-step')), still: 'i-theme', r: R(976, 228, 292, 190), b: B(618, 228) },
  { id: 'shape', title: 'Shape each campaign', text: 'Each territory becomes a route: a line, a look and the reasoning (Why) for the client. Open one to rewrite it, and slide the dials (Wry ↔ Sincere, Quiet ↔ Loud) before anything is ranked.', target: frame(hook('ideation.world')), still: 'i-world', r: R(44, 120, 876, 660), b: B(932, 200), bw: 322 },
  { id: 'choose', title: 'You choose', text: 'In Greenlight, Napkin scores each route against the brief without knowing whose it is. It’s a second opinion: you decide. Press Greenlight on the routes you’ll take forward.', target: frame(hook('ideation.greenlight')), still: 't-ideation-doc', r: R(40, 320, 884, 452), b: B(940, 330), bw: 322 },
  { id: 'send', title: 'Present and send', text: 'Lock the routes you’re presenting, then Send the client copy (they see only that version), or Download PDF. Present (top) shows the board full screen in the room.', target: SHARE, still: 'ideation-share', r: R(827, 90, 340, 62), b: B(469, 90) },
  { id: 'portals', title: 'Take it further: Portals', text: 'Portals sends greenlit routes into Production or Deck Maker with their lines, look and reasons. Nobody retypes anything.', target: page(tid('portals-panel'), tid('portals')), still: 'ideation-portals', r: R(617, 84, 468, 350), b: B(259, 84) },
], pro: [
  { id: 'room', title: 'Running the room', desc: 'Present mode, zoom, tidy', steps: [
    { id: 'controls', title: 'Your controls', text: 'Present shows the board full screen. Undo takes back the last move. Tidy puts cards back in place. − + zoom; Fit all shows everything.', target: frame(hook('ideation.controls')), still: 'i-board', r: R(900, 70, 366, 32), b: B(542, 70) } ] },
  { id: 'grounded', title: 'Ideas grounded in facts', desc: 'Link cards to the brief and research', steps: [
    { id: 'links', title: 'What cards rest on', text: 'An agent can link ideas to facts from the brief and research. Each link waits as a dashed chip until you Accept or Ignore it.', target: frame(hook('ideation.links')), still: 'i-theme', r: R(976, 520, 292, 150), b: B(618, 520) } ] },
  { id: 'territories', title: 'Territories your way', desc: 'Make your own', steps: [
    { id: 'own', title: 'Make your own', text: 'Drag cards onto New theme to start a territory. Cards added later wait in the tray below until you group them.', target: frame(hook('ideation.new-theme')), still: 'i-board', r: R(790, 164, 150, 486), b: B(432, 164) } ] },
  { id: 'alive', title: 'Bring it to life', desc: 'See it in the world', steps: [
    { id: 'world', title: 'See it in the world', text: 'Moment by moment shows the campaign in each medium the brief names (a brief that names none: A weekend with it, real places over a weekend). All on one wall lays every execution out together, like a pin-up. ▶ Play animatic and ▶ Read it aloud let you see and hear it.', target: frame(hook('ideation.world-views')), still: 'i-world', r: R(44, 344, 876, 36), b: B(44, 398) } ] },
  { id: 'exports', title: 'Every export', desc: 'For the client and the team', steps: [
    { id: 'formats', title: 'Other formats', text: 'Export… gives you the board, each campaign’s one-pager and the client copy. What the room said is a PDF of every card, by territory, with who said it.', target: SHARE, still: 'ideation-share', r: R(827, 520, 340, 130), b: B(469, 520) } ] },
] }

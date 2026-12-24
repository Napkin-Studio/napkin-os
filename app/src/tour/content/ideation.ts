// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours (features/guided-tours.clan): the words are the owner's approved mock, word for word.
import type { Tour } from '../types'
import { B, R, SHARE, frame, hook, newDoc, page, tid } from './at'
export const ideation: Tour = { id: 'ideation', name: 'Ideation', quick: [
  { id: 'new', title: 'Start a board', text: 'Click + New board. Once it’s open, link your brief or research from Portals (top bar) so ideas build on it.', target: page(newDoc('ideation')), still: 't-ideation-list', r: R(360, 322, 272, 132), b: B(2, 322) },
  { id: 'capture', title: 'Capture the room', text: 'Type every idea as it’s said and press Enter. Idea ▾ marks it as an idea, question, line, execution or reference. Pick who’s speaking first, and each card is credited.', target: frame(hook('ideation.capture')), still: 'i-board', r: R(72, 696, 820, 52), b: B(910, 545) },
  { id: 'push', title: 'Push an idea', text: 'Click a card. Say where it should go and press Ask an agent, or use a shortcut: Same way (more like it), Opposite (flip it), Next door (a neighbouring idea), Challenge (pressure-test it).', target: frame(hook('ideation.card-actions')), still: 'i-card', r: R(34, 330, 162, 78), b: B(214, 330) },
  { id: 'combine', title: 'Combine and group', text: 'Shift-click several cards to combine them, or make them a new theme. Drag cards between themes. Undo is at the top.', target: frame(hook('ideation.multi')), still: 'i-multi', r: R(965, 149, 315, 651), b: B(607, 149) },
  { id: 'campaigns', title: 'Next step: campaigns', text: 'Three steps across the top: Board, Campaigns, Greenlight. Open the campaigns builds a campaign route from each theme. Find where the board is thin suggests directions the room missed.', target: frame(hook('ideation.next-step')), still: 'i-theme', r: R(970, 150, 300, 370), b: B(610, 150) },
  { id: 'shape', title: 'Shape each campaign', text: 'Each theme becomes a route: a line, a look and the reasoning (Why) for the client. Open one to rewrite it, and slide the dials (Wry ↔ Sincere, Quiet ↔ Loud) before anything is ranked.', target: frame(hook('ideation.world')), still: 'i-world', r: R(18, 123, 928, 674), b: B(906, 203), bw: 322 },
  { id: 'choose', title: 'You choose', text: 'In Greenlight, Napkin scores each route against the brief without knowing whose it is. It’s a second opinion: you decide. Press Greenlight on the routes you’ll take forward.', target: frame(hook('ideation.greenlight')), still: 't-ideation-doc', r: R(18, 123, 928, 677), b: B(918, 133), bw: 322 },
  { id: 'send', title: 'Present and share', text: 'Share → Export… gives you the client copy and each campaign’s one-pager, or Download PDF. Present (top) shows the board full screen in the room.', target: SHARE, still: 'ideation-share', r: R(826, 55, 340, 608), b: B(468, 55) },
  { id: 'portals', title: 'Take it further: Portals', text: 'Portals sends greenlit routes into Production or Deck with their lines, look and reasons. Nobody retypes anything.', target: page(tid('portals-panel'), tid('portals')), still: 'ideation-portals', r: R(616, 57, 470, 555), b: B(258, 57) },
], pro: [
  { id: 'room', title: 'Running the room', desc: 'Present mode, zoom, tidy', steps: [
    { id: 'controls', title: 'Your controls', text: 'Present shows the board full screen. Undo takes back the last move. Tidy puts cards back in place. − + zoom; Fit all shows everything.', target: frame(hook('ideation.controls')), still: 'i-board', r: R(900, 70, 366, 32), b: B(542, 70) } ] },
  { id: 'grounded', title: 'Ideas grounded in facts', desc: 'Link cards to the brief and research', steps: [
    { id: 'links', title: 'What cards rest on', text: 'An agent can link ideas to facts from the brief and research. Each link waits as a dashed chip until you Accept or Ignore it.', target: frame(hook('ideation.links')), still: 'i-card', r: R(978, 485, 288, 292), b: B(618, 485) } ] },
  { id: 'territories', title: 'Themes your way', desc: 'Make your own', steps: [
    { id: 'own', title: 'Make your own', text: 'Drag cards onto New theme to start a theme. Cards added later wait in the tray below until you group them.', target: frame(hook('ideation.new-theme')), still: 'i-board', r: R(762, 172, 175, 472), b: B(404, 172) } ] },
  { id: 'alive', title: 'Bring it to life', desc: 'See it in the world', steps: [
    { id: 'world', title: 'See it in the world', text: 'A weekend with it shows the campaign in real places over a weekend. All on one wall lays every execution out together, like a pin-up. ▶ Play animatic and ▶ Read it aloud let you see and hear it.', target: frame(hook('ideation.world-views')), still: 'i-world', r: R(47, 348, 250, 32), b: B(47, 402) } ] },
  { id: 'exports', title: 'Every export', desc: 'For the client and the team', steps: [
    { id: 'formats', title: 'Other formats', text: 'Export… gives you the board, each campaign’s one-pager and the client copy. What the room said is a PDF of every card, by theme, with who said it.', target: SHARE, still: 'ideation-share', r: R(826, 55, 340, 608), b: B(468, 55) } ] },
] }

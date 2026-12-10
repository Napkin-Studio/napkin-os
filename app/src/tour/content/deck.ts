// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours (features/guided-tours.clan): the words are the owner's approved mock, word for word.
import type { Tour } from '../types'
import { B, R, all, frame, hook, newDoc, page, tid } from './at'
export const deck: Tour = { id: 'deck', name: 'Deck Maker', quick: [
  { id: 'new', title: 'Start a deck', text: 'Click + New deck.', target: page(newDoc('deck')), still: 't-deck-list', r: R(647, 300, 273, 132), b: B(289, 300) },
  { id: 'pitch', title: 'Say what you’re pitching', text: 'A line is enough: client, product, audience, budget and timing, like this (an example client). The more you include, the fewer questions Napkin asks.', target: frame(hook('deck.ask')), still: 'ls-deck', r: R(94, 374, 672, 128), b: B(784, 374) },
  { id: 'options', title: 'Pick the kind of deck and the look', text: 'Options → Change: pitch, credentials, tender or investor deck; presented or read; slide size; and your agency’s look, so every slide matches your template.', target: frame(hook('deck.options')), still: 'd-ask', r: R(70, 435, 720, 62), b: B(808, 435) },
  { id: 'stop', title: 'You sign off the story', text: 'For pitches, turn on Stop at every step: you approve the storyline, the creative territory and the idea before any slides are made.', target: frame(hook('deck.stop')), still: 'ls-deck', r: R(846, 450, 162, 38), b: B(488, 450) },
  { id: 'bring-in', title: 'Bring it in, then build', text: 'Attach the client’s files, past case studies or your creds deck to use as proof points. Bring in the brief or research so every figure points to its source. Then Build deck.', target: all(frame(hook('deck.attach'), hook('deck.bring-in'), hook('deck.build'))), still: 'ls-deck2', r: R(72, 306, 718, 450), b: B(808, 306) },
  { id: 'line', title: 'Change any line', text: 'Click any line on this slide: Edit it yourself, or Write it again… with a note like “fewer words”. Pick other slides on the left.', target: frame(hook('deck.slide')), still: 'd-deck', r: R(250, 312, 646, 372), b: B(914, 312) },
  { id: 'slide-again', title: 'Rewrite a whole slide', text: 'Make this slide again…, add a note (“warmer, shorter, lead with the figure”), then Make it again. Its title, figures and sources stay. History can undo it.', target: frame(hook('deck.slide-again')), still: 'd-again', r: R(935, 465, 315, 232), b: B(577, 465) },
  { id: 'approve', title: 'Clear ‘Needs you’, then approve', text: 'Needs you lists figures to confirm (FIGURE) and ideas to accept (PROPOSAL). Clear them, then press Approve the deck (top). That marks it signed off and ready to export.', target: frame(hook('deck.needs')), still: 'd-deck', r: R(936, 256, 322, 512), b: B(578, 256) },
  { id: 'export', title: 'Export', text: 'Export: an editable PowerPoint (speaker notes, appendix hidden), PDF or a web deck. Edited after exporting? Press Update the files. Full screen presents it here.', target: frame(hook('deck.export')), still: 'd-deck', r: R(516, 206, 72, 50), b: B(606, 206) },
  { id: 'portals', title: 'Sources stay up to date', text: 'Portals (top bar) shows what this deck was built from, and flags when a source changes. Update this deck pulls the change in; your own edits stay.', target: page(tid('portals-warning'), tid('portals-panel'), tid('portals')), still: 'deck-portals', r: R(618, 84, 466, 140), b: B(260, 84) },
], pro: [
  { id: 'sign-offs', title: 'The three sign-offs', desc: 'Storyline, territory, idea', steps: [
    { id: 'three', title: 'With Stop at every step on', text: '1 Storyline: rewrite, reorder (⋮⋮), remove or ＋ Add a beat, then Approve.\n2 Territory: pick a route, or ＋ Bring your own route.\n3 Idea: tweak the idea line, then Build the work around my idea.', target: frame(hook('deck.stop')), still: 'ls-deck', r: R(846, 450, 162, 38), b: B(360, 277), bw: 460 } ] },
  { id: 'slides', title: 'Every slide in detail', desc: 'Layouts, notes, sources', steps: [
    { id: 'layout', title: 'Layout and speaker notes', text: 'Layout: try another layout for this slide, like Cards split or Big number. Speaker notes: Edit the notes for whoever presents.', target: frame(hook('deck.layout')), still: 'd3-layout', r: R(932, 462, 330, 296), b: B(574, 462) },
    { id: 'built-from', title: 'What it’s built from', text: 'The slide panel shows what the slide says and where each figure comes from.', target: frame(hook('deck.built-from')), still: 'd-again', r: R(936, 250, 318, 200), b: B(578, 250) } ] },
  { id: 'downloads', title: 'Every download', desc: 'Files for every use', steps: [
    { id: 'export', title: 'Export', text: 'Web deck (opens in a browser, with presenter view), PowerPoint, Animated deck, and PDF.', target: frame(hook('deck.export')), still: 'd-deck', r: R(516, 206, 72, 50), b: B(606, 206) } ] },
] }

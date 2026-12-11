// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours (features/guided-tours.clan): the words are the owner's approved mock, word for word.
import type { Tour } from '../types'
import { B, R, SHARE, LOCK, all, frame, hook, newDoc, page, tid } from './at'
export const research: Tour = { id: 'research', name: 'Research', quick: [
  { id: 'new', title: 'Ask a question', text: 'Click + New research question.', target: page(newDoc('research')), still: 't-research-list', r: R(361, 322, 272, 132), b: B(651, 322) },
  { id: 'question', title: 'One sharp question', text: 'Name the client, the market and the one thing you need to know, like this. Not sure? Try an example.', target: frame(hook('research.ask')), still: 'ls-research', r: R(98, 240, 712, 148), b: B(850, 240) },
  { id: 'start', title: 'Your own data, then start', text: '+ adds your own data: client studies, panel data, past decks. Napkin labels it first-hand. Pick lenses (Codes = cultural and semiotic), markets or years if you want. Then Start research.', target: all(frame(hook('research.picks'), hook('research.start'))), still: 'ls-research', r: R(70, 486, 770, 198), b: B(858, 486) },
  { id: 'understood', title: 'Did Napkin understand?', text: 'The report starts by restating your question. ‘You said’ and ‘We inferred’ show where each answer came from. ‘Still missing’ lists what it would still like to know. Wrong? Read the ask again and correct it.', target: frame(hook('research.ask-read')), still: 't-research-doc', r: R(66, 366, 684, 350), b: B(768, 366) },
  { id: 'section', title: 'What each section rests on', text: 'Click any section, line or number to see the facts and sources behind it. ‘Couldn’t find’ lists the gaps. ‘Tried 1 site’ means Napkin only looked in one place: treat it as open, not answered.', target: frame(hook('research.inspector')), still: 'r-section', r: R(816, 224, 440, 544), b: B(458, 224) },
  { id: 'map', title: 'Is it solid?', text: 'The Evidence map shows every fact’s source and how sure Napkin is: Sure, Fairly sure or Thin, and whether it’s first-hand, a research firm or press. Check it before you quote a figure.', target: frame(hook('research.map'), '[data-view="map"]'), still: 'r3-map', r: R(508, 212, 754, 560), b: B(150, 212) },
  { id: 'follow-up', title: 'Ask a follow-up', text: 'Type a follow-up in plain words and press Ask. Napkin looks it up and adds what it finds, with sources.', target: frame(hook('research.follow-up')), still: 'r2-askbox', r: R(832, 525, 406, 96), b: B(474, 525) },
  { id: 'lock', title: 'Sign it off', text: 'When nothing needs your answer, press Lock the report. That version is frozen. New data next week? Reopen it: every version is kept.', target: LOCK, still: 'r2-doc', r: R(832, 261, 408, 70), b: B(474, 261) },
  { id: 'send', title: 'Send it', text: 'Download PDF to send the report. Copy link (below it) shares it with people in your agency.', target: SHARE, still: 'research-share', r: R(827, 90, 340, 52), b: B(469, 90) },
  { id: 'portals', title: 'Take it further: Portals', text: 'Portals (top bar) lists what’s already built from this research. Press New next to a tool to start from it, with every fact and source carried over.', target: page(tid('portals-panel'), tid('portals')), still: 'research-portals', r: R(617, 222, 468, 340), b: B(259, 222) },
], pro: [
  { id: 'aim', title: 'Aiming the research', desc: 'Lenses, markets and dates', steps: [
    { id: 'lenses', title: 'Lenses, markets, window', text: 'Lenses: Market, Brands, Consumer, Codes, Moments, Media, Regulation, Effectiveness. Markets: tap a country, or + for more. Window: the years to look at.', target: frame(hook('research.picks')), still: 'ls-research', r: R(70, 486, 770, 124), b: B(858, 486) } ] },
  { id: 'gaps', title: 'Filling the gaps', desc: 'What Napkin left out or couldn’t find', steps: [
    { id: 'gaps', title: 'Left out, not used, couldn’t find', text: 'These lists show what Napkin left out, found but didn’t use, or couldn’t find. On a gap, press Research this to load it into the Ask box. Nothing runs until you press Ask.', target: frame(hook('research.gaps')), still: 'r2-askbox', r: R(832, 384, 406, 90), b: B(474, 384) } ] },
  { id: 'redo', title: 'Bigger changes', desc: 'Redo part of the research', steps: [
    { id: 'more-menu', title: 'The ⋯ menu', text: 'Rewrite from the facts, Work out the findings again, or Research again… with new lenses or markets.', target: page(tid('doc-menu'), tid('doc-more')), still: 'r2-menu', r: R(924, 62, 288, 276), b: B(566, 70) } ] },
  { id: 'check-ask', title: 'Checking the ask', desc: 'Make sure Napkin heard you right', steps: [
    { id: 'fields', title: 'Field by field', text: 'Each field says You said, Confirmed or We inferred. Click an inferred one: Yes, that’s right, or Change it…', target: frame(hook('research.ask-read')), still: 't-research-doc', r: R(69, 422, 678, 256), b: B(765, 422) } ] },
] }

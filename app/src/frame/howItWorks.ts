// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// How each tool works, in a few short lines (owner, 2026-12-04: "one short page
// per tool ... in the theme that the tool is, and just hover it over the
// existing tool so they can see just a small write up"). Shown from the plate's
// card, over the open tool, in the tool's own look. Plain words; what the
// person does, and what the agents do for them.

import type { ToolKey } from './tools'

export interface HowItWorks {
  /** One sentence: what the tool is for. */
  lead: string
  /** The steps, in order: a short name and one line each. */
  steps: [string, string][]
  /** Where the work goes next. */
  next: string
}

export const HOW_IT_WORKS: Record<ToolKey, HowItWorks> = {
  research: {
    lead: 'Research answers one question about a market, with a source behind every fact.',
    steps: [
      ['Ask', 'Write the question, and add any files you already have.'],
      ['Read', 'The agents search the open web and your files, and pin each fact to where it came from.'],
      ['Find', 'They work the facts into findings. Where sources disagree, you make the call.'],
      ['Lock', 'When the calls are settled, lock the report. That version is the one others build on.'],
    ],
    next: 'From Portals, a locked report becomes a brief, Territories, a production or a deck.',
  },
  brief: {
    lead: 'Brief turns client notes, calls and research into a one-page creative brief.',
    steps: [
      ['Bring', 'Drop in notes, a call transcript or a deck, or start from research.'],
      ['Draft', 'The agents write each part of the brief and say what each part rests on.'],
      ['Shape', 'Click a part to work on it, or double-click to write it yourself. Your words are kept.'],
      ['Lock', 'Lock it for handoff. Send the client copy from Share, and record their answer there.'],
    ],
    next: 'From Portals, a brief becomes research, Territories, a production or a deck.',
  },
  territories: {
    lead: 'Territories finds the campaign routes worth making, from a brief or research.',
    steps: [
      ['Pick', 'Choose the insights to work from.'],
      ['Explore', 'A crew of agents takes each insight a different way and develops the routes.'],
      ['Judge', 'A blind judge ranks the routes and says what each one rests on.'],
      ['Greenlight', 'You greenlight the routes worth making. Compare them, or present them one by one.'],
    ],
    next: 'From Portals, the greenlit routes go on to a production or a deck.',
  },
  prod: {
    lead: 'Production makes the work itself: scripts, storyboards, frames and films, on one canvas.',
    steps: [
      ['Plan', 'Bring in a brief or routes, and write or ask for the script.'],
      ['Board', 'The agents plan the shots and draw the frames. You change what you want.'],
      ['Make', 'Frames become clips; the edit and the sound come together in the rooms.'],
      ['Render', 'The Review agent checks the cut before you render the film.'],
    ],
    next: 'From Portals, a production becomes a deck.',
  },
  deck: {
    lead: 'Deck builds a board deck from a brief and its facts.',
    steps: [
      ['Start', 'Choose what the deck is for: a pitch, a tender, credentials or creative work.'],
      ['Build', 'The agents write the slides from the brief, the research and the routes.'],
      ['Review', 'Each slide says where it came from. Fix the errors, supply what is missing, then approve it.'],
      ['Present', 'Present it, or download it as a web deck, PowerPoint or PDF.'],
    ],
    next: 'A deck is the end of the line: nothing is made from it.',
  },
}

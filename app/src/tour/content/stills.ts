// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Still } from '../types'

const ALT: Record<string, string> = {
  'm-desk': 'The desk: a circle for each client',
  'm-form': 'The New client form open on the desk',
  'm-dial': 'A client’s circle opened into its dial of tools',
  'm-client': 'A client’s page, with its work sorted by tool and a Needs you list',
  't-brief-doc': 'A finished brief open in Brief Maker, with the panel on the right',
  'brief-share': 'The Share menu open on a brief',
  't-brief-list': 'Brief Maker’s page for a client, with the + New brief button',
  'ls-brief': 'A new brief: the box where you write the ask',
  'b2-doc': 'A finished brief with its parts',
  'b2-part': 'One part of a brief selected, with its controls on the right',
  'b2-redraft': 'The Redraft box open on a part of a brief',
  'b3-review': 'The Review notes on a brief, one verdict for each part',
  'brief-portals': 'The Portals menu open on a brief',
  't-research-list': 'Research’s page for a client, with the + New research question button',
  'ls-research': 'A new research question: the box where you write it',
  't-research-doc': 'A finished research report, starting with the restated question',
  'r-section': 'A research section selected, with its facts and sources on the right',
  'r3-map': 'The Evidence map showing each fact’s source and strength',
  'r2-askbox': 'The follow-up question box at the foot of a research report',
  'r2-doc': 'A finished research report with the Lock the report button',
  'r2-menu': 'The ⋯ menu open on a research report',
  'research-share': 'The Share menu open on a research report',
  'research-portals': 'The Portals menu open on a research report',
  't-ideation-list': 'Ideation’s page for a client, with the + New board button',
  'i-board': 'An ideation board with cards, themes and the box to type an idea',
  'i-card': 'One idea card selected, with ways to push it further',
  'i-multi': 'Several idea cards selected to combine into one',
  'i-theme': 'One territory on the board, with its ideas and links',
  'i-world': 'A campaign route opened, with its line, look and reasoning',
  't-ideation-doc': 'The Greenlight step, scoring each campaign route',
  'ideation-share': 'The Share menu open on an ideation board',
  'ideation-portals': 'The Portals menu open on an ideation board',
  't-deck-list': 'Deck Maker’s page for a client, with the + New deck button',
  'ls-deck': 'A new deck: the box where you say what you are pitching',
  'd-ask': 'The deck options for kind of deck, size and look',
  'ls-deck2': 'A new deck with files attached and sources brought in, ready to build',
  'd-deck': 'A finished deck with its slides, the Needs you list and Export',
  'd-again': 'The Make this slide again box open on a slide',
  'd3-layout': 'A slide’s layout and speaker notes',
  'deck-portals': 'The Portals menu open on a deck',
  't-prod-list': 'Production’s page for a client, with the + New production button',
  'p-canvas': 'The production canvas, with the brief and scripts joined by arrows',
  'p-story': 'The storyboard, with a frame for each shot',
  'p3-shot': 'One shot selected, with its camera settings',
  'p-edit': 'The edit room, with the timeline of clips',
  'p3-edit': 'The edit room with the Render ad button',
  'prod-share': 'The Share menu open in Production',
  'prod-portals': 'The Portals menu open in Production',
  'p-make': 'The Make room, with the Bin on the left',
}

/** The pictures shown when a step's element is not on screen: 1280x800 stills, taken on UAT by app/uat/tourStills.uat.ts. */
export const STILLS: Record<string, Still> = Object.fromEntries(
  Object.entries(ALT).map(([id, alt]) => [id, { src: `/tours/stills/${id}.jpg`, alt }]),
)

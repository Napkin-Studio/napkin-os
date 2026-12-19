// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours (features/guided-tours.clan): the words are the owner's approved mock, word for word.
import type { Tour } from '../types'
import { B, R, SHARE, LOCK, frame, hook, page, tid } from './at'
export const welcome: Tour = { id: 'welcome', name: 'Napkin Studio', pro: [], quick: [
  { id: 'welcome', card: true, still: 'm-desk', title: 'Welcome to Napkin Studio', text: 'Let’s take a quick look around. It takes about a minute.' },
  { id: 'clients', title: 'Your clients', text: 'Your agency’s clients are listed here. Need a new one? Click + New client, add the name and sector (for example Drinks), then Add client. Check the list first so you don’t add one twice.', target: page(tid('add-form'), tid('add-client')), still: 'm-form', r: R(74, 377, 1132, 91), b: B(74, 492) },
  { id: 'open-client', title: 'Open your client', text: 'Each circle is a client. Click one to see your tools for them.', target: page(tid('client-circle')), still: 'm-desk', r: R(74, 527, 132, 181), b: B(392, 500) },
  { id: 'tools', title: 'Your tools', text: 'Brief, Research, Ideation, Production and Deck. Pick one to start, or click the middle to see all of this client’s work. A YOUR CALL tag means something there is waiting for you.', target: page(tid('dial')), still: 'm-dial', r: R(66, 163, 360, 360), b: B(470, 210), round: true },
  { id: 'client-page', title: 'Everything for this client', text: 'All their work lives on this page, sorted by tool. Needs you lists questions only you can answer: “2 calls” means two of them are waiting.', target: page(tid('client-needs'), tid('client-page')), still: 'm-client', r: R(100, 255, 1080, 161), b: B(770, 542) },
  { id: 'booth', title: 'The panel on the right', text: 'Every tool has this panel (Napkin calls it the Booth). It shows what you can do next, and anything that needs you first.', target: frame(hook('booth')), still: 't-brief-doc', r: R(884, 91, 380, 571), b: B(526, 91) },
  { id: 'lock', title: 'Lock = signed off', text: 'When a piece of work is agreed, press Lock. That version is frozen and safe to send. You can reopen it later. Every version is kept.', target: LOCK, still: 't-brief-doc', r: R(898, 150, 352, 205), b: B(530, 230) },
  { id: 'send', title: 'Send it to the client', text: 'Share → Download PDF, or Send the client copy. Notes marked internal stay hidden. When they reply, press Record the client’s answer so the team sees it.', target: SHARE, still: 'brief-share', r: R(826, 55, 340, 630), b: B(468, 55) },
  { id: 'decisions', title: 'Decisions', text: 'Decisions (bottom right) lists everything waiting for you across the agency, and a record of who changed what. A big number on day one is normal: it’s everyone’s work, not yours alone.', target: page(`${tid('bottom-line')} ${tid('decisions')}`, tid('decisions')), still: 't-brief-doc', r: R(1190, 778, 76, 20), b: B(832, 545) },
  { id: 'portals', title: 'Every tool is connected', text: 'Portals (top bar) turns this work into the next thing in one click: a brief becomes research, ideas, a film or a deck, and everything it knows goes with it. “Research changed” means newer research is ready to bring in.', target: page(tid('portals')), still: 't-brief-doc', r: R(865, 16, 223, 32), b: B(507, 70) },
  { id: 'help', help: true, title: 'Help is always here', text: 'Click Help anytime to see this tour again. Each tool has its own short tour, and a ‘Become a pro’ section for every feature.', target: page(tid('tour-help')), still: 'm-client', r: R(1186, 718, 80, 40), b: B(828, 567) },
] }

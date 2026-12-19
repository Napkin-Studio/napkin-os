// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Guided tours (features/guided-tours.clan): the words are the owner's approved mock, word for word.
import type { Tour } from '../types'
import { B, R, all, hook, newDoc, page } from './at'
export const prod: Tour = { id: 'prod', name: 'Production', quick: [
  { id: 'new', title: 'Start a production', text: 'Click + New production. It opens on an empty canvas. The next steps show one we’ve filled in.', target: page(newDoc('prod')), still: 't-prod-list', r: R(360, 446, 272, 132), b: B(2, 446) },
  { id: 'script', title: 'Begin with a script', text: 'Click + to add a script. Already have an approved brief? Use Portals → Link a brief. Then Write with the Script agent.', target: page(hook('prod.rail')), still: 'p-canvas', r: R(15, 228, 46, 385), b: B(79, 228) },
  { id: 'canvas', title: 'The canvas holds everything', text: 'The brief, scripts, storyboards and films appear here, joined by arrows. Double-click anything to open it.', target: page(hook('prod.canvas')), still: 'p-canvas', r: R(0, 63, 1280, 709), b: B(838, 63), bw: 258 },
  { id: 'storyboard', title: 'The storyboard', text: 'The Director agent plans shots from the script. Drag ⋮⋮ to reorder. Each frame has a version (v1, v2…). Keep a person locks a character so they look the same in every shot.', target: page(hook('prod.storyboard')), still: 'p-story', r: R(110, 198, 1060, 602), b: B(0, 0), bw: 520 },
  { id: 'clips', title: 'More shots, then clips', text: '+ Add shot adds your own. Make clips turns the frames into video. Change a frame later and its clip is flagged out of date.', target: all(page(hook('prod.add-shot'), hook('prod.make-clips'))), still: 'p-story', r: R(899, 72, 84, 28), b: B(541, 76) },
  { id: 'direct', title: 'Direct each shot', text: 'Click a shot to set shot size, angle and camera move, and add references. Make it again creates a new take; the old one stays in the Bin.', target: page(hook('prod.shot-panel')), still: 'p3-shot', r: R(919, 254, 343, 546), b: B(31, 334) },
  { id: 'cut', title: 'Cut the ad', text: 'Order and trim clips on the timeline, add Text and Captions. Watch the length: the orange tag says if you’re over or under the target. Select a stretch and press Change this part… to ask for a fix.', target: page(hook('prod.timeline')), still: 'p-edit', r: R(236, 473, 1044, 299), b: B(236, 210) },
  { id: 'sound', title: 'Sound', text: 'Open Sound adds voice-over, music and effects.', target: page(hook('prod.open-sound')), still: 'p-edit', r: R(526, 624, 92, 44), b: B(864, 603) },
  { id: 'render', title: 'Render', text: 'Render ad makes the final film. When it’s done, a Download button appears in the Edit room.', target: page(hook('prod.render')), still: 'p3-edit', r: R(1083, 71, 95, 32), b: B(725, 74) },
  { id: 'share', title: 'Sharing', text: 'Clients can’t open Napkin links yet: send them the rendered film to approve. Share gives your team all the media as a zip, a copy, or an agency link.', target: page(hook('prod.share-menu'), hook('prod.share')), still: 'prod-share', r: R(817, 59, 346, 462), b: B(459, 73) },
  { id: 'portals', title: 'Take it further: Portals', text: 'Portals (top bar): Make from this production starts a deck with the frames and scripts. Below, decks already made from it.', target: page(hook('prod.portals-menu'), hook('prod.portals')), still: 'prod-portals', r: R(616, 53, 470, 486), b: B(258, 71) },
], pro: [
  { id: 'from-brief', title: 'Starting from the brief', desc: 'Bring in briefs and routes', steps: [
    { id: 'link-brief', title: 'Link a brief', text: 'Portals → Link a brief… picks one from Brief. It lands on the canvas, linked.', target: page(hook('prod.link-brief'), hook('prod.portals')), still: 'prod-portals', r: R(624, 192, 454, 46), b: B(266, 192) },
    { id: 'routes', title: 'Campaign routes', text: 'Campaigns from Ideation arrive as cards with their palette, why, words and what they must not be.', still: 'p-canvas', r: R(330, 250, 530, 380), b: B(878, 250) } ] },
  { id: 'canvas', title: 'Drawing on the canvas', desc: 'Notes, pictures, links', steps: [
    { id: 'tools', title: 'Canvas tools', text: 'Draw, add sticky notes, pictures and links, to plan around the script.', target: page(hook('prod.rail')), still: 'p-canvas', r: R(15, 228, 46, 385), b: B(79, 228) } ] },
  { id: 'sync', title: 'Keeping it in sync', desc: 'Out-of-date clips', steps: [
    { id: 'out-of-date', title: 'Out of date?', text: 'When you change a frame, its clip is marked out of date. Update brings it in line.', target: page(hook('prod.out-of-date')), still: 'p-story', r: R(520, 122, 240, 28), b: B(778, 122) } ] },
  { id: 'bin', title: 'The Bin', desc: 'Every take and picture', steps: [
    { id: 'bin', title: 'The Bin', text: 'Every take, render, image and upload lives here. Drop a picture onto a shot as its start frame.', target: page(hook('prod.bin')), still: 'p-make', r: R(0, 226, 236, 546), b: B(234, 226) } ] },
  { id: 'finishing', title: 'Finishing', desc: 'Timeline tools', steps: [
    { id: 'edit-tools', title: 'Edit tools', text: 'Mute a clip. Split cuts it in two. Ripple closes the gap after a cut. Snap lines clips up. + Text and Captions add words. Keys sets moves over time. Preview plays the cut.', target: page(hook('prod.edit-tools')), still: 'p-edit', r: R(661, 73, 374, 28), b: B(661, 135) } ] },
] }

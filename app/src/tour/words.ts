// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Every fixed word the tours say, taken from the owner's mock. Counts are computed, never typed.

import type { Tour } from './types'

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export const W = {
  help: 'Help',
  helpTitle: 'Help and tours',
  helpLabel: 'Help and tours',
  proTag: 'PRO',
  // The welcome card
  welcomeAria: 'Welcome',
  welcomeShow: 'Show me around',
  welcomeSkip: 'Skip for now',
  welcomeFoot: 'You can replay this anytime from ',
  // A tool's intro
  introShow: 'Show me around',
  introPro: 'Become a pro',
  introNot: 'Not now',
  // The end card
  endTag: '✓ BASICS DONE',
  endAria: 'Tour finished',
  endBody: 'There’s a lot more you can do. Become a pro: every feature, in short chapters you can pick from.',
  endBack: 'Back to work',
  // The picker
  pickerTag: 'PRO',
  pickerBody: 'Pick what you want to learn. Each one takes about a minute.',
  pickerBack: 'Back to work',
  done: '✓ Done',
  // The overlay
  next: 'Next',
  back: 'Back',
  nextStep: 'Next step',
  toastWelcome: 'That’s the tour. Click Help (bottom right) anytime to see it again.',
  toastQuick: 'That’s the basics. Want every feature? Click ? → Become a pro.',
} as const

export const introTitle = (t: Tour) => `New to ${t.name}?`
export const introBody = (t: Tour) => `Here’s how to get the most out of it, in ${plural(t.quick.length, 'quick step')}.`
export const menuQuickTitle = 'Show me around'
export const menuQuickDesc = (t: Tour) => `The basics, in ${plural(t.quick.length, 'step')}`
export const menuProTitle = (t: Tour) => `Become a pro at ${t.name}`
export const menuProDesc = (t: Tour) => `Every feature, in ${plural(t.pro.length, 'short chapter')}`
export const endTitle = (t: Tour) => `That’s the basics of ${t.name}`
export const endPro = (t: Tour) => `Become a pro at ${t.name} →`
export const pickerTitle = (t: Tour) => `Become a pro at ${t.name}`
export const chapterDesc = (desc: string, steps: number) => `${desc} · ${plural(steps, 'step')}`

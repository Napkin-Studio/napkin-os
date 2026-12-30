// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The data-tour hooks: the contract between the tour content and the pages it points at.
// tests/tourHooks.test.ts (frames) and production-tool's tour.test.tsx (Production) keep them present.
export const FRAME_HOOKS = {
  'brief-maker': ['booth', 'lock', 'brief.ask', 'brief.examples', 'brief.start', 'brief.part-chips', 'brief.assumption',
    'brief.part-actions', 'brief.redraft', 'brief.after-lock', 'brief.questions', 'brief.review', 'brief.part-layout',
    'brief.look', 'brief.logos', 'brief.history'],
  'campaign-research': ['booth', 'research.ask', 'research.picks', 'research.start', 'research.ask-read',
    'research.inspector', 'research.map', 'research.follow-up', 'research.gaps'],
  'ideation': ['booth', 'ideation.capture', 'ideation.card-actions', 'ideation.multi', 'ideation.next-step',
    'ideation.world', 'ideation.greenlight', 'ideation.controls', 'ideation.links', 'ideation.new-theme', 'ideation.world-views'],
  'deck-maker': ['booth', 'deck.ask', 'deck.options', 'deck.stop', 'deck.attach', 'deck.bring-in', 'deck.build',
    'deck.slide', 'deck.slide-again', 'deck.needs', 'deck.export', 'deck.layout', 'deck.built-from'],
} as const
export const PROD_HOOKS = ['prod.rail', 'prod.canvas', 'prod.storyboard', 'prod.add-shot', 'prod.make-clips',
  'prod.shot-panel', 'prod.timeline', 'prod.open-sound', 'prod.render', 'prod.share', 'prod.share-menu', 'prod.portals',
  'prod.portals-menu', 'prod.link-brief', 'prod.bin', 'prod.edit-tools', 'prod.out-of-date'] as const
/** Attributes that are contracts already, usable as they are. */
export const KNOWN_ATTRS = ['data-clan-part', 'data-clf-lock', 'data-sp="regen"', 'data-view="map"'] as const
/** Shell test ids the content may use. */
export const SHELL_TESTIDS = ['add-form', 'add-client', 'client-circle', 'dial', 'client-needs', 'client-page', 'bottom-line',
  'decisions', 'portals', 'portals-menu', 'portals-panel', 'portals-make', 'portals-warning', 'portals-fresh', 'share',
  'share-menu', 'doc-more', 'doc-menu', 'tool-page', 'new-doc', 'tour-help'] as const

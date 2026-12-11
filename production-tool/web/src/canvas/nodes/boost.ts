// Every node's head reads at any zoom that shows it (features/pt-producer.clan, canvas v2; owner 2026-12-11): a node's
// head and its one summary line never draw under NODE_TEXT_MIN px on screen. The cards are scaled with the canvas
// (NodeLayer); as the view zooms out these grow inside the card to make up for it, up to BOOST_MAX times.

/** The smallest a node's head draws on screen. */
export const NODE_TEXT_MIN = 11
/** The most a node's head grows inside its card. */
export const BOOST_MAX = 1.6
/** The head's own size in the card (canvas px): `.bl-cardhead`'s 12.5 px. */
const HEAD_PX = 12.5

/** How much a node's head and summary grow at `zoom`: 1 at 88% and up, BOOST_MAX at 55% and down. */
export function nodeBoost(zoom: number): number {
  const z = zoom > 0 ? zoom : 1
  return Math.min(BOOST_MAX, Math.max(1, NODE_TEXT_MIN / (HEAD_PX * z)))
}

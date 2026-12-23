# Ideation: the room's ideas on a board, built into campaigns

An Ideation document holds the room's ideas on a board, grouped into campaign themes and built into one campaign (a route) for each
theme; then Greenlight, as Territories had it. Its shape is `docs/contracts/ideation.md` and `schema.json`; the document is the only state.

**How it starts.** Blank, or with Continue in, Ideation, from a Brief Maker or Research Tool document; a brief can also be linked later. The
host spin-off carries the source whole under `data.upstream.<source document id>` (the facts, findings and sources are merged into this
document's own members and the host builds `data.projection` from them). All of it is read-only: no one writes under `upstream` or
`projection`. With no brief the room can still put up cards; the insights and the agents' starters come once a brief arrives.

**The three steps.**
1. Board: insights, then ideas (the room's, typed with who said them and a kind; the agents', starters once the insights land, then only on
   request), then themes (the agents find them; the room moves cards, makes, names and redesigns themes).
2. Campaigns: one route for each theme (`origin.kind = board`, `origin.theme`). Pressing Build the campaigns is the `campaigns` gate's approval.
   Develop (worlds, checks, the blind judge) follows.
3. Greenlight: `greenlit`, `sends`. The greenlight approval is the hand-off; there is no document lock.

**Rules every agent keeps.**
- Cite, never copy. A claim names its source (`brief:<field>`, `f_` a pin, `fi_` a finding, `x_` its own find, `in_` an insight); the value is
  read from what was carried.
- One decision per card, theme or campaign an agent makes, naming it in `targets`. A patch path no decision names is refused.
- What a person wrote last is held: no agent writes it. Where an agent would place a held card elsewhere or name a held theme differently,
  it records a proposal beside it.
- A new document starts with `run.approvals` empty. A spin-off never carries an approval: no gate is passed before a person passes it.
- A finding a person rejected upstream is never used.
- Do not generate or edit HTML.

## What the page writes
- A person's write is one decision on the leaf path (`board.ideas.<id>.theme`), pinned, with a named action (`add_idea`, `move_idea`,
  `name_theme`, ...). Adding a card never calls the middleware.
- `board.look` is how the board looks (`x-clan-appearance`): no reason needed, one rolling entry.
- The page never writes `run.state`, `run.stage`, `run.gate` or `run.agent`: those are the engine's.
- No figure of money appears on any screen. Fonts are Newsreader and Geist ExtraBold only.

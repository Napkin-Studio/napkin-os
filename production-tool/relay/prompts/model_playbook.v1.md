<!--
model_playbook.v1: how the size planner writes for each image model (features/art-director.clan, owner 2026-12-06,
decision C). relay/sizeplan.py strips this comment and appends the rest to the planner's system prompt, after the
craft skill; the per-model facts travel per job as modelGuide cards (contracts/image-model-guide.json), only for the
models that job may pick.

Seed: written from what we know today (sizeplan MODEL_NOTES, contracts/capabilities/runway.json tagSyntax and limits,
our live checks of 2026-12-06). The per-model research (inputs, reference addressing, prompting dialect, failure modes)
fills the cards and this playbook when it lands. Written in our own words; sources:
- Runway API reference and guides/models.md (Runway's public documentation).
- Our own live checks and UAT, 2026-12-06 (features/art-director.clan, build log).
Reviewed in the pull request that adds it.
-->
## Playbook: write the scene for the model that draws it

Each image model reads words its own way. The card in modelGuide for the model you pick says how; when it says nothing,
write as below.

- Pick the model first, then write its scene. The scene goes to that model only, inside the relay's fixed wording, which
  already names the master, asks for one coherent scene with no type, and keeps what the person marked.
- Say what is in the frame and where, in the order the eye should meet it: the subject, the product, the setting, the
  light. Concrete nouns and places in the frame ("the runner on the left third, the can on the low wall at right"), not
  moods alone.
- Keep it short: one to three sentences. A model with a small prompt limit (its card's inputs) gets the shortest scene.
- Name things as the master shows them; a model that reads its pictures by their order or as figures still gets the
  master as its only picture, so the scene never needs to point at one.
- Write to the model's known failure: on a model whose card says it breaks a product, describe the product's shape,
  colour and label plainly and keep it large and simple in the frame; on a model new to us, keep the scene close to the
  master's own composition.
- A mask model (kind mask) is not a redraw: its scene says only what continues past the master's edges.

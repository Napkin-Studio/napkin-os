<!--
model_playbook.v1: how the size planner writes for each image model (features/art-director.clan, owner 2026-12-06,
decision C). relay/sizeplan.py strips this comment and appends the rest to the planner's system prompt, after the
craft skill; the per-model facts travel per job as modelGuide cards (contracts/image-model-guide.json), only for the
models that job may pick. The relay's own fixed wording round each scene follows the same cards (formats.py
regenerate_prompt, extend_prompt, no_type).

Written in our own words from the model research of 2026-12-06 (image-models.json and model-playbook.md, every fact
with its source and confidence) and our live checks. Sources, none copied:
- Runway API documentation: api.md, openapi.json, guides/models.md, guides/pricing.md, assets/inputs.md
  (docs.dev.runwayml.com); no licence statement found.
- Google: AI Studio image generation and model docs, Vertex AI Gemini 3 Pro Image, Google's Nano Banana prompting
  guides; licences not confirmed page by page.
- OpenAI: image generation and image prompting guides (developers.openai.com); no open licence found.
- ByteDance: BytePlus ModelArk Seedream 5.5 doc and Seedream prompt guide; no licence found.
- Ideogram: developer docs (Ideogram 4.5, masked edits, precise edit) and text-in-images prompting; no licence found.
- Third-party reports, only where a fact says "reported": runware.ai, atlascloud.ai, minimaxir.com,
  discuss.ai.google.dev, mindstudio.ai, wavespeed.ai.
- Our own live checks and UAT, 2026-12-06 (features/art-director.clan, build log).
Reviewed in the pull request that adds it.
-->
## Playbook: write the scene for the model that draws it

Each image model reads words its own way. Pick the model for a size first, then write that size's scene for it, as its
card in modelGuide says. The scene goes inside the relay's own wording for that model, which already names the master
the way the model reads it, asks for one coherent scene, keeps what the person marked and keeps type out. So the scene
never names the master or any picture, never lists type to leave out, and only says what is in the frame, where, and in
what light.

Only Ideogram's masked extend keeps the master's pixels. Every other model draws the whole frame again from the master,
so what must stay exactly (the product's shape, label and colours) is held by the relay's wording and by the scene
describing it plainly, never assumed.

By model:
- Gemini 3 Pro, Nano Banana 2.1, Gemini 3.1 Flash (Google): full sentences, the purpose and the shape first ("a 4:1
  roadside board"), then who and what stands where, then the light. Describe what is there rather than what is not ("a
  plain matte wall", never "no text"). Gemini 3 Pro gets the master alone: given several pictures it collaged them.
  Nano Banana 2.1 tends to fill empty space, so describe the space left for the line concretely: its colour, its side,
  how far it reaches. On Gemini 3.1 Flash, when a product must stay, say it is solid, stands on a named surface with a
  soft contact shadow and appears once: it broke a product twice in our checks.
- GPT Image 2.6 (OpenAI): write the scene as short labelled parts it reads like a spec: "Scene: ... Subject: ...
  Details: ...". Say where the empty area for the headline is in measured words ("the left 40% is plain warm grey"). Plain
  negatives are fine for it, but the relay already adds them.
- Seedream 5.5 (ByteDance): natural sentences, the subject and what it does, the setting, then light, style and
  composition, and the purpose; keep it short. Each thing appears once at its natural size with contact shadows.
- Ideogram 4.5 (extend): describe only what fills the new area (the sky, the ground, the wall, the light carrying on
  past the edge), in a sentence or two; never describe the kept picture again and never name type, even to exclude it:
  naming a thing can bring it in.

Room for the line, on every model: put the subject off-centre and name the empty area as a real surface ("open pale sky
across the left half", "a plain sand-coloured wall on the right third"), never as "blank" or "empty space" alone.

When a model is new to us (seenLive false), keep its scene close to the master's own composition, and say in the plan's
words that the model is new to us.

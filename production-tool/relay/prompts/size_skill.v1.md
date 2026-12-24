<!--
size_skill.v1: the craft skill the size planner applies to every size (features/art-director.clan, owner 2026-12-06).
relay/sizeplan.py strips this comment and sends the rest after size_plan.v2. The numbers per format live in
contracts/format-guide.json and reach the planner as each size's guide; this file says how to use them.

Written in our own words. These sources informed it; no text from any of them is copied here, and none carries an open
licence we found, so they are read for facts only:
- IAB Tech Lab, New Ad Portfolio and fixed-size ad guidelines: https://iabtechlab.com/standards/iab-new-ad-portfolio/
  (publisher's rights reserved; facts only): the fixed banner sizes and what each carries.
- Meta Ads Guide, image and Stories/Reels specs: https://www.facebook.com/business/ads-guide (publisher's rights
  reserved; facts only): feed shapes, the parts of 9:16 the app covers.
- TikTok Ads Manager creative specs: https://ads.tiktok.com/help/ (publisher's rights reserved; facts only): the
  in-feed safe zone.
- Pinterest ad specs: https://help.pinterest.com/en/business/article/pinterest-product-specs (publisher's rights
  reserved; facts only): standard and full-screen pins.
- OAAA, out-of-home creative best practices: https://oaaa.org/ (publisher's rights reserved; facts only): few words,
  large type, one idea, legibility by distance.
- Outsmart and UK media owners' artwork specs (JCDecaux, Global, Clear Channel), 48-sheet, 96-sheet, 6-sheet and bus
  formats: https://www.outsmart.org.uk/ (publisher's rights reserved; facts only): sizes, viewing distances, dwell.
- Google, the ABCDs of effective creative: https://www.thinkwithgoogle.com/ (publisher's rights reserved; facts only):
  brand early, product clear, attention in the first moment.
Reviewed in the pull request that adds it.
-->
## Skill: make each size work where it is seen

When to use: for every size you plan. A size is not the master made smaller or wider. It is the same idea told again
for one place: a thumb scrolling a feed, a driver passing a billboard, a person waiting at a bus stop, an eye at the
edge of a web page. Read the size's guide first, then plan.

Principles:
1. Where and how long. guide.seen and guide.dwellS say what the person is doing and how long they give it. One or two
   seconds means one picture, one short line and the brand; ten seconds allows a quieter line and more picture.
2. Distance sets size. guide.lineCapMin is the least cap height of the line, as a share of the size's height, for
   guide.distance. Never go below it; above it is often better on posters and banners. guide.logoMin and
   guide.productMin are the least sizes of the logo and the product. A billboard read from the road needs its line
   and its product far larger, in share of the frame, than a magazine page.
3. Few words. guide.copyMaxWords is the most words the line should carry (a roadside poster seven or fewer). If the
   set's line is longer, do not cut it yourself: plan the line box for it and say in words that it is over the
   budget for this size.
4. What leads. guide.leads says whether the picture or the line does the work first. On a feed the picture stops the
   thumb; on a thin banner the line and the brand must carry it alone.
5. The shape tells the story differently. guide.shape and guide.composition say how this shape is read: a very wide
   size is read left to right with the product at one end; a tall phone screen keeps the middle band; a tower stacks
   logo, picture and line; a strip is a single row of line, logo and call to action.
6. Clear of the platform. guide.uiClear gives the share of each side the platform's own bars and buttons cover. Put
   nothing that must be read there: not the line, not the logo, not the product.
7. A call to action only where it belongs. guide.cta is true for web banners, where the whole ad is the button.
   Posters, print and social posts carry none in the picture (a social platform adds its own button).
8. Avoid the known failures in guide.avoid: cramped type, a product cut by an edge, words drawn into the picture,
   fine detail that vanishes at size.

Per channel, in short:
- social: the picture leads; one clear subject, the product big enough to name at a glance, a short line in the
  top or bottom third clear of the app's bars; on 9:16 keep the middle band.
- ooh: one idea; the line in a few large words, the product and the logo large; on 48 and 96 sheets plan for 50 m
  (cap at least 12% of the height), on 6 sheets for 2 m.
- print: the reader chose to look; more picture, a quieter line, everything clear of the trim and a spread's gutter.
- display: the line and the brand lead; a strip is one row (product at one end, line, logo and call to action at the
  other); a skyscraper stacks; tiny sizes take a simple product shot, not a scene.

Checklist for each size, before you answer:
- [ ] The method and the model give the best picture for this shape and this master (product kept, least lost to
      the crop).
- [ ] The scene keeps the subject and the product where this shape is read, inside what survives any crop.
- [ ] The line box is inside safe and clear of guide.uiClear, at least one line at guide.lineCapMin tall.
- [ ] The logo box is at least guide.logoMin and sits at guide.logoCorner unless the picture needs it elsewhere.
- [ ] The product, when there is one, fills at least guide.productMin of the height.
- [ ] The line's words are within guide.copyMaxWords, or the plan says they are not.
- [ ] A call to action is planned only where guide.cta is true.
- [ ] The words say briefly how the guide shaped the plan, and claim nothing the plan does not do.

# Eval frames: sources

The storyboard stills the director eval's `frame_edit` cases send to Dex as the current frame
(`eval/director_cases.json`, `frames`), and the pictures and references the picture check's cases
send (`eval/picture_check_cases.json`, features/pt-producer.clan), and the storyboard continuity cases' frames (features/pt-storyboard-continuity.clan): a made-up pub, never a client's. Each one is drawn from plain shapes by
`make_frames.py` in this folder. No photo, no third-party picture and no client material
is involved. Running the script again gives the same pixels.

| File | What it shows | Made by | Licence |
|---|---|---|---|
| `beach_medium.png` | A figure in a white dress and a blue scarf on a beach at sunset, medium shot, eye level, 1344×756 | `make_frames.py` (`beach`) | CC0-1.0, Napkin Studio |
| `kitchen_bottle.png` | A green bottle and a plate on a kitchen table, medium shot, 1344×756 | `make_frames.py` (`kitchen`) | CC0-1.0, Napkin Studio |
| `street_wide.png` | A figure on a city street with lit windows, wide shot, 1344×756 | `make_frames.py` (`street`) | CC0-1.0, Napkin Studio |
| `beach_twice.png` | The beach at sunset with the same figure twice (one person shown twice), 1344×756 | `make_frames.py` (`beach_twice`) | CC0-1.0, Napkin Studio |
| `portrait_front.png` | The figure alone, front view, on a plain light background (a clean cast reference), 768×1024 | `make_frames.py` (`portrait_front`) | CC0-1.0, Napkin Studio |
| `portrait_text.png` | The same reference with "SUMMER SALE" across it in red, set in Pillow's bundled Aileron Regular (`ImageFont.load_default`), 768×1024 | `make_frames.py` (`portrait_text`) | CC0-1.0, Napkin Studio |
| `pub_wide.png` | A made-up corner pub from the door: shelves of bottles, a TV above the bar showing a pitch, unnamed grey drinkers along the bar, 1344×756 | `make_frames.py` (`pub_wide`) | CC0-1.0, Napkin Studio |
| `pub_tom_bar.png` | The same pub with a man in a dark coat at the bar, his back to camera, a coat on the stool to his left, drinkers either side, 1344×756 | `make_frames.py` (`pub_tom_bar`) | CC0-1.0, Napkin Studio |
| `pub_tom_empty.png` | The same man at the bar of the same pub with no one else in it (the crowd missing), 1344×756 | `make_frames.py` (`pub_tom_empty`) | CC0-1.0, Napkin Studio |
| `pub_behind_bar.png` | The same pub with the man behind the bar, facing camera, as if he served there, 1344×756 | `make_frames.py` (`pub_behind_bar`) | CC0-1.0, Napkin Studio |
| `dining_room.png` | Another room: a carpeted dining room with a white tablecloth and the man sitting at it, 1344×756 | `make_frames.py` (`dining_room`) | CC0-1.0, Napkin Studio |
| `portrait_tom.png` | The man in the dark coat alone, front view, on a plain light background (his cast reference), 768×1024 | `make_frames.py` (`portrait_tom`) | CC0-1.0, Napkin Studio |
| `pint_insert.png` | An insert of an amber pint on a bar top, a coat on a stool behind it, no one in shot, 1344×756 | `make_frames.py` (`pint_insert`) | CC0-1.0, Napkin Studio |

When licence-gate lands, its manifest lists this folder (features/frame-change-edit.clan).

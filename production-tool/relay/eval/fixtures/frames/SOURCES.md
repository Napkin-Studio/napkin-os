# Eval frames: sources

The storyboard stills the director eval's `frame_edit` cases send to Dex as the current frame
(`eval/director_cases.json`, `frames`), and the pictures and references the picture check's cases
send (`eval/picture_check_cases.json`, features/pt-producer.clan). Each one is drawn from plain shapes by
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

When licence-gate lands, its manifest lists this folder (features/frame-change-edit.clan).

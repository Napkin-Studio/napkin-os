"""python -m producer show <run folder>    what happened, in plain words
python -m producer stop <run folder>    ask a working run to stop"""

import sys
from pathlib import Path

from .record import Record
from .show import lines


def main(args: list[str]) -> int:
    if len(args) != 2 or args[0] not in ("show", "stop"):
        print(__doc__)
        return 2
    if not (Path(args[1]) / "record.jsonl").exists():
        print("There is no run in that folder.")
        return 1
    if args[0] == "show":
        print("\n".join(lines(args[1])))
    else:
        Record(args[1], write=False).ask_stop()
        print("Asked it to stop.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

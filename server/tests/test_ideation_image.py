"""ideation-board: the middleware image carries what Ideation reads, as test_territory_image.py does for Territories.

Ideation runs in the same engine package (engine/territory, board mode). It reads its own schema (contract.IDEATION_TEMPLATE), the seed
runner.prepare fills a spun-off board from, and its pipeline declaration (config.pipeline_paths globs app/templates/*/app/pipeline.yaml, so a
pipeline the image does not carry is a task nobody routes). This test lays server/Dockerfile's COPY lines out under a temporary /srv/napkin and
prepares and checks a board from there, with only this environment's packages."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

from test_territory_image import DOCKERFILE, ROOT, WORKDIR, copies

#: What Ideation reads at run time beyond what Territories already needs, relative to the repository root.
NEEDED = ["app/templates/ideation/app/pipeline.yaml", "app/templates/ideation/schema.json", "app/templates/ideation/seed.json",
          "app/templates/ideation/example/data.json"]


def landed() -> list[str]:
    out = []
    for srcs, dest in copies():
        for s in srcs:
            assert (ROOT / s).exists(), f"server/Dockerfile copies {s}, which is not in the repository"
            multi = len(srcs) > 1 or dest.endswith("/")
            out.append(str(Path(dest) / Path(s).name) if multi else dest)
    return out


def test_the_dockerfile_copies_every_path_ideation_reads():
    got = landed()
    for need in NEEDED:
        want = "/srv/napkin/" + need
        assert any(want == l or want.startswith(l.rstrip("/") + "/") for l in got), f"server/Dockerfile does not carry {need}"
    assert WORKDIR in DOCKERFILE.read_text()


def test_a_board_is_prepared_and_checked_from_the_image_layout(tmp_path):
    base = tmp_path / "srv" / "napkin"
    for srcs, dest in copies():
        d = tmp_path / dest.lstrip("/")
        for s in srcs:
            src = ROOT / s
            to = d / src.name if (len(srcs) > 1 or dest.endswith("/") or d.is_dir()) else d
            to.parent.mkdir(parents=True, exist_ok=True)
            if src.is_dir():
                shutil.copytree(src, to, dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__"))
            else:
                shutil.copy(src, to)
    code = r'''
import json
from territory import contract, runner
sample = contract.example("data", board=True)
assert not contract.problems(sample), contract.problems(sample)[:3]
seed = json.loads((contract.IDEATION_TEMPLATE / "seed.json").read_text())
doc = runner.prepare({"upstream": sample["upstream"], "board": seed["board"], "run": dict(seed["run"])})
assert "board" in doc and "expeditions" not in doc, sorted(doc)
assert not contract.problems(doc), contract.problems(doc)[:3]
print(json.dumps({"ok": True, "template": str(contract.IDEATION_TEMPLATE)}))
'''
    env = {"PATH": "/usr/bin:/bin", "PYTHONPATH": str(base / "engine"), "HOME": str(tmp_path)}
    out = subprocess.run([sys.executable, "-c", code], cwd=base / "server", env=env, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr[-1500:]
    got = json.loads(out.stdout.strip().splitlines()[-1])
    assert got["ok"] and got["template"].startswith(str(base)), got        # read from the image layout, not from the repository
    assert Path(got["template"], "seed.json").exists()

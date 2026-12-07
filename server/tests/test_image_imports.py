"""The middleware image installs only the runtime dependencies (server/Dockerfile: ``uv sync --no-dev``) and copies parts of the engine beside
the server. Every third-party package that code imports when its module loads must be a runtime dependency, or the cloud fails where the tests,
which have the dev group too, pass. (UAT, 2026-12-07: Make pictures answered "the middleware failed to handle this task", ``No module named
'yaml'``, from visuals.safety; features/ideation-pictures.clan.) An import inside a function is allowed to be optional and is not checked."""
import ast
import re
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SERVER = ROOT / "server"

#: an import name -> its distribution, where the two differ
DIST = {"yaml": "pyyaml", "PIL": "pillow", "psycopg": "psycopg", "anthropic": "anthropic", "typesafe": "typesafe-sdk"}


def _runtime() -> set[str]:
    deps = tomllib.loads((SERVER / "pyproject.toml").read_text())["project"]["dependencies"]
    return {re.split(r"[\[<>=!~ ]", d, maxsplit=1)[0].lower() for d in deps}


def _copied_engine() -> list[Path]:
    """The engine paths server/Dockerfile copies into the image (``COPY engine/<x> ../engine/<x>``), Python files only."""
    out = []
    for line in (SERVER / "Dockerfile").read_text().splitlines():
        m = re.match(r"\s*COPY\s+(.+?)\s+\.\./engine/", line)
        if not m:
            continue
        for src in m.group(1).split():
            p = ROOT / src
            out += sorted(p.rglob("*.py")) if p.is_dir() else ([p] if p.suffix == ".py" else [])
    return [p for p in out if "tests" not in p.parts]


def _top_level_imports(p: Path) -> set[str]:
    """Imports in the module body (and its top-level if/try blocks), not inside a function or class."""
    names = set()

    def walk(body):
        for n in body:
            if isinstance(n, ast.Import):
                names.update(a.name.split(".")[0] for a in n.names)
            elif isinstance(n, ast.ImportFrom) and n.module and n.level == 0:
                names.add(n.module.split(".")[0])
            elif isinstance(n, ast.If):
                walk(n.body), walk(n.orelse)
            elif isinstance(n, ast.Try):
                pass        # a guarded import is optional by design
    walk(ast.parse(p.read_text()).body)
    return names


def test_the_engine_the_image_carries_imports_only_runtime_dependencies():
    files = _copied_engine()
    assert any(p.name == "frames.py" for p in files), "the Dockerfile still copies engine/territory"
    local = {p.stem for p in files} | {p.name for p in (ROOT / "engine").iterdir() if p.is_dir()}
    runtime, missing = _runtime(), []
    for p in files:
        for mod in _top_level_imports(p):
            if mod in sys.stdlib_module_names or mod in local or mod == "__future__":
                continue
            if DIST.get(mod, mod).lower() not in runtime:
                missing.append(f"{p.relative_to(ROOT)} imports {mod}")
    assert not missing, "not a runtime dependency of server/pyproject.toml: " + "; ".join(missing)

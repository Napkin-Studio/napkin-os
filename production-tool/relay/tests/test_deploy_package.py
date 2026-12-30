"""Every contracts file the relay reads at run time is in the Lambda package (.github/workflows/deploy-production-tool.yml).

2026-12-20: the relay deployed from feat/set-agent crashed on its first request because the package had no
contracts/set-kit.json, which setplan.py reads to build Claude's system prompt. The relay's tests read the contracts
from the repo, so nothing caught it before AWS. This reads the package step as written and checks each file the
runtime modules open through contracts_dir() (scripts/, eval/ and local.py run from the repo, not on Lambda)."""
import fnmatch
import re
from pathlib import Path

RELAY = Path(__file__).resolve().parent.parent
WORKFLOW = RELAY.parent.parent / ".github" / "workflows" / "deploy-production-tool.yml"
LOCAL_ONLY = {"local.py"}


def runtime_reads() -> set[str]:
    """Paths under contracts/ that run-time modules read: `contracts_dir() / "a"` and `/ "a" / NAME` via constants."""
    reads: set[str] = set()
    for f in RELAY.rglob("*.py"):
        rel = f.relative_to(RELAY)
        if rel.parts[0] in {"tests", "scripts", "eval"} or rel.name in LOCAL_ONLY:
            continue
        text = f.read_text()
        for m in re.finditer(r'contracts_dir\(\) / "([^"]+)"(?: / "([^"]+)")?', text):
            reads.add(m[1] + ("/" + m[2] if m[2] else ""))
        if 'contracts_dir() / "examples" / name' in text:   # example(name): the names are module constants
            for c in re.findall(r'^EXAMPLE_\w+ = "([^"]+)"', text, re.M):
                reads.add("examples/" + c)
    reads.discard("examples")   # a folder, read only as examples/<name> (added above)
    return reads


def packaged() -> list[str]:
    """What the package step copies into contracts/: globs and folders, relative to production-tool/contracts/."""
    out: list[str] = []
    for line in WORKFLOW.read_text().splitlines():
        if line.strip().startswith("cp ") and "pkg/contracts" in line:
            out += [a.removeprefix("production-tool/contracts/") for a in line.split()[1:] if a.startswith("production-tool/contracts/")]
    return out


def covered(path: str, globs: list[str]) -> bool:
    return any(fnmatch.fnmatch(path, g) or path == g or path.startswith(g.rstrip("/") + "/") for g in globs)


def test_every_runtime_contracts_read_is_packaged():
    reads, globs = runtime_reads(), packaged()
    assert {"set-kit.json", "common.schema.json"} <= reads, reads   # the scan sees what it must
    missing = sorted(p for p in reads if not covered(p, globs))
    assert not missing, f"read at run time but not copied into the Lambda package by {WORKFLOW.name}: {missing}"


def test_the_producer_worker_stays_out_of_the_lambda():
    """The Set worker (TypeScript and its Node bundle, features/producer-run-host.clan) runs in the run task, never in
    the relay's Lambda."""
    step = WORKFLOW.read_text()
    assert "--exclude producer/set/worker" in step

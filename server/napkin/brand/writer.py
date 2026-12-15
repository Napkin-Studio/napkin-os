"""The host's naming rule for a Brand Clan file, and the actor a build writes as (contract 7).

The build job writes nothing itself (features/brand-build-host-save.clan): its result carries a write plan, and the host carries it
out once when the finished job's reply comes back through it, as `process:brand_build`. The plan names every file as the host will
(`asset_path`), so the candidate can point at a file before it is there, and the host checks the name it gives each file against it."""

import hashlib

ACTOR = "process:brand_build"


def asset_path(name: str, data: bytes) -> str:
    """The host's naming rule for a file (contract 7): `human/assets/<sha10>-<name>`, sha10 the first 10 hex digits of the SHA-256 of its bytes."""
    return f"human/assets/{hashlib.sha256(data).hexdigest()[:10]}-{name}"

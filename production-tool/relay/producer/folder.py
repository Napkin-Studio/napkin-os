"""Where a run keeps its own files, besides its record: the workspace's set, the result, the run's settings. On the
command line and in tests a folder on disk; in the run task the run's prefix in S3 (s3folder.py). Each write is whole
or not at all."""

from __future__ import annotations

import os
from pathlib import Path


class Folder:
    def __init__(self, path: str | Path):
        self.path = Path(path)

    def read(self, name: str) -> bytes | None:
        try:
            return (self.path / name).read_bytes()
        except FileNotFoundError:
            return None

    def write(self, name: str, data: bytes) -> None:
        to = self.path / name
        to.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        part = to.with_name(f".{to.name}.part")
        with open(part, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        part.replace(to)

    def delete(self, name: str) -> None:
        (self.path / name).unlink(missing_ok=True)

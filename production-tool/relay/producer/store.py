"""Where a run's record and files are kept (features/producer-run-host.clan). The record (record.py) is the same
everywhere; only this changes under it.

  LocalStore  a folder: record.jsonl, locked with flock, each line on disk before the next thing happens. The command
              line and the tests.
  S3Store     the run's prefix in S3, in the run task and the relay: each event its own object, events/<n>, written
              only if no object of that name is there (If-None-Match). Two writers of one run cannot both write event
              n: the second is told so and stops, which is what flock does on one machine. A checkpoint (record.jsonl)
              of the first events is kept so a reader gets the record in a few requests.

Both are also the run's Folder: run.json, set.json, result.json, each written whole or not at all."""

from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path

from .folder import Folder


class Elsewhere(RuntimeError):
    """Another process writes this run."""

    def __init__(self):
        super().__init__("This run is being worked on by another process.")


class Store(Folder):
    """What Record needs. A Store is also the run's Folder."""

    def fresh(self) -> Store:
        """The same place, with nothing held: each Record opens its own."""
        return type(self)(self.path)

    def lock(self) -> None: ...
    def load(self, write: bool) -> list[dict]: ...
    def append(self, n: int, line: str) -> None: ...
    def put_file(self, sha: str, data: bytes) -> None: ...
    def file(self, sha: str) -> bytes: ...
    def size(self, sha: str) -> int: ...
    def exists(self) -> bool: ...
    def close(self) -> None: ...

    def ask_stop(self) -> None:
        self.write("stop", b"")

    def stop_asked(self) -> bool:
        return self.read("stop") is not None

    def clear_stop(self) -> None:
        self.delete("stop")


class LocalStore(Store):
    def __init__(self, path: str | Path):
        super().__init__(path)
        self.record = self.path / "record.jsonl"
        self._file = None

    def lock(self) -> None:
        self.path.mkdir(parents=True, exist_ok=True, mode=0o700)
        self._file = os.fdopen(os.open(self.record, os.O_RDWR | os.O_CREAT, 0o600), "r+b")
        try:
            fcntl.flock(self._file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self._file.close()
            self._file = None
            raise Elsewhere() from None

    def load(self, write: bool) -> list[dict]:
        raw = self.record.read_bytes() if self.record.exists() else b""
        whole = raw[:raw.rfind(b"\n") + 1]      # a line cut off by a crash was never a fact
        if self._file:
            self._file.truncate(len(whole))
            self._file.seek(len(whole))
        return [json.loads(line) for line in whole.splitlines()]

    def append(self, n: int, line: str) -> None:
        self._file.write(line.encode() + b"\n")
        self._file.flush()
        os.fsync(self._file.fileno())

    def put_file(self, sha: str, data: bytes) -> None:
        files = self.path / "files"
        files.mkdir(exist_ok=True, mode=0o700)
        if not (files / sha).exists():
            part = files / f"{sha}.part"
            part.write_bytes(data)
            part.replace(files / sha)

    def file(self, sha: str) -> bytes:
        return (self.path / "files" / sha).read_bytes()

    def size(self, sha: str) -> int:
        return (self.path / "files" / sha).stat().st_size

    def exists(self) -> bool:
        return self.record.exists()

    def ask_stop(self) -> None:
        (self.path / "stop").touch()

    def close(self) -> None:
        if self._file:
            self._file.close()
            self._file = None

    def __str__(self) -> str:
        return str(self.path)


def _code(e: Exception) -> str:
    return str(getattr(e, "response", {}).get("Error", {}).get("Code", ""))


class S3Store(Store):
    """A run's prefix in a bucket, through a boto3 S3 client (or anything with the same five calls)."""

    EVERY = 64      # a checkpoint every this many events, and when the writer closes

    def __init__(self, s3, bucket: str, prefix: str):
        self.s3, self.bucket, self.prefix = s3, bucket, prefix.strip("/")
        self.path = Path(self.prefix)       # a name for messages; nothing is read from disk
        self._lines: list[str] = []
        self._writer = False
        self._checked = 0                   # events in the last checkpoint written or read

    def fresh(self) -> S3Store:
        return S3Store(self.s3, self.bucket, self.prefix)

    def _key(self, name: str) -> str:
        return f"{self.prefix}/{name}"

    def _event(self, n: int) -> str:
        return self._key(f"events/{n:09d}.json")

    # ── the Folder ──
    def read(self, name: str) -> bytes | None:
        try:
            return self.s3.get_object(Bucket=self.bucket, Key=self._key(name))["Body"].read()
        except Exception as e:
            if _code(e) in ("NoSuchKey", "404", "NotFound"):
                return None
            raise

    def write(self, name: str, data: bytes) -> None:
        self.s3.put_object(Bucket=self.bucket, Key=self._key(name), Body=data)

    def delete(self, name: str) -> None:
        self.s3.delete_object(Bucket=self.bucket, Key=self._key(name))

    # ── the record ──
    def lock(self) -> None:
        self._writer = True

    def load(self, write: bool) -> list[dict]:
        head = (self.read("record.jsonl") or b"").decode()
        lines = [line for line in head.splitlines() if line]
        self._checked = len(lines)
        after = self._event(len(lines) - 1) if lines else None
        keys: list[str] = []
        token = None
        while True:
            kw = {"Bucket": self.bucket, "Prefix": self._key("events/")}
            if token:
                kw["ContinuationToken"] = token
            elif after:
                kw["StartAfter"] = after
            page = self.s3.list_objects_v2(**kw)
            keys += [o["Key"] for o in page.get("Contents", [])]
            if not page.get("IsTruncated"):
                break
            token = page["NextContinuationToken"]
        for k in sorted(keys):
            n = int(k.rsplit("/", 1)[1].split(".")[0])
            if n != len(lines):
                raise RuntimeError(f"The run's record has a gap at event {len(lines)}.")
            lines.append(self.s3.get_object(Bucket=self.bucket, Key=k)["Body"].read().decode())
        self._lines = lines
        return [json.loads(line) for line in lines]

    def append(self, n: int, line: str) -> None:
        try:
            self.s3.put_object(Bucket=self.bucket, Key=self._event(n), Body=line.encode(), IfNoneMatch="*")
        except Exception as e:
            if _code(e) in ("PreconditionFailed", "412", "ConditionalRequestConflict", "409"):
                raise Elsewhere() from None
            raise
        self._lines.append(line)
        if len(self._lines) - self._checked >= self.EVERY:
            self._checkpoint()

    def _checkpoint(self) -> None:
        self.write("record.jsonl", ("\n".join(self._lines) + "\n").encode())
        self._checked = len(self._lines)

    def put_file(self, sha: str, data: bytes) -> None:
        self.write(f"files/{sha}", data)

    def file(self, sha: str) -> bytes:
        data = self.read(f"files/{sha}")
        if data is None:
            raise FileNotFoundError(sha)
        return data

    def size(self, sha: str) -> int:
        return len(self.file(sha))

    def exists(self) -> bool:
        return self.read("record.jsonl") is not None or self.read("events/000000000.json") is not None

    def close(self) -> None:
        if self._writer and len(self._lines) > self._checked:
            self._checkpoint()
        self._writer = False

    def __str__(self) -> str:
        return f"s3://{self.bucket}/{self.prefix}"


def as_store(where: str | Path | Store) -> Store:
    return where.fresh() if isinstance(where, Store) else LocalStore(where)

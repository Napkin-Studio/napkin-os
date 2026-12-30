"""A bucket in memory with the five S3 calls the Producer's S3Store and run routes use, and S3's conditional write:
put_object with IfNoneMatch="*" fails 412 PreconditionFailed when the key is there (features/producer-run-host.clan)."""

from __future__ import annotations

import io
import threading


class S3Error(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.response = {"Error": {"Code": code}}


class FakeS3:
    def __init__(self):
        self.objects: dict[tuple[str, str], bytes] = {}
        self.calls: list[str] = []
        self._lock = threading.Lock()

    def put_object(self, *, Bucket, Key, Body, IfNoneMatch=None, **_):
        with self._lock:
            self.calls.append("put")
            if IfNoneMatch == "*" and (Bucket, Key) in self.objects:
                raise S3Error("PreconditionFailed")
            self.objects[Bucket, Key] = Body if isinstance(Body, bytes) else Body.encode()
        return {}

    def get_object(self, *, Bucket, Key, **_):
        self.calls.append("get")
        if (Bucket, Key) not in self.objects:
            raise S3Error("NoSuchKey")
        return {"Body": io.BytesIO(self.objects[Bucket, Key])}

    def delete_object(self, *, Bucket, Key, **_):
        self.calls.append("delete")
        self.objects.pop((Bucket, Key), None)
        return {}

    def copy_object(self, *, Bucket, Key, CopySource, **_):
        self.calls.append("copy")
        src = (CopySource["Bucket"], CopySource["Key"])
        if src not in self.objects:
            raise S3Error("NoSuchKey")
        self.objects[Bucket, Key] = self.objects[src]
        return {}

    def list_objects_v2(self, *, Bucket, Prefix="", StartAfter="", ContinuationToken=None, MaxKeys=1000, **_):
        self.calls.append("list")
        keys = sorted(k for b, k in self.objects if b == Bucket and k.startswith(Prefix) and k > (ContinuationToken or StartAfter))
        page = keys[:MaxKeys]
        out = {"Contents": [{"Key": k} for k in page], "IsTruncated": len(keys) > MaxKeys}
        if out["IsTruncated"]:
            out["NextContinuationToken"] = page[-1]
        return out

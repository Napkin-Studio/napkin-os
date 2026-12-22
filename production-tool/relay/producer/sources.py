"""What a run may read. The scope is set by our code when the run starts; a tool sees only a Library, which already
leaves out every other campaign, client and brand and whatever a person marked Internal only. A file is asked for by
the id the Library gave it and looked up in a dict: there is no path and no address to play tricks with."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass

ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
PAGE_CHARS = 22_000     # a text with no pages of its own is cut into pieces of this size
BRAND = "brand_clan"


class ToolError(Exception):
    """Something Claude should be told in words and can act on. Nothing was changed."""


@dataclass(frozen=True)
class Scope:
    """Whose work this run is. `brand` is this campaign's own brand clan."""
    tenant: str
    client: str
    campaign: str
    brand: str | None = None


@dataclass(frozen=True)
class Page:
    text: str = ""
    image: tuple[str, Callable[[], bytes]] | None = None    # (media type, its bytes)


@dataclass(frozen=True)
class Source:
    """`internal` has no default on purpose: whoever lists a source has to say."""
    id: str
    name: str
    kind: str
    pages: tuple[Page, ...]
    tenant: str
    client: str
    campaign: str | None
    internal: bool
    brand: str | None = None        # for a brand clan: whose
    from_client: bool = False       # the client's own words: all the Critic may read
    note: str | None = None         # what could not be read of it, and why


def _belongs(s: Source, scope: Scope) -> bool:
    if (s.tenant, s.client) != (scope.tenant, scope.client):
        return False
    if s.kind == BRAND:
        return scope.brand is not None and s.brand == scope.brand
    return s.campaign == scope.campaign


class Library:
    def __init__(self, scope: Scope, sources: Iterable[Source]):
        self.held_back = {"internal": 0, "elsewhere": 0}
        self._by_id: dict[str, Source] = {}
        for s in sources:
            if not _belongs(s, scope):
                self.held_back["elsewhere"] += 1
            elif s.internal is not False:
                self.held_back["internal"] += 1
            elif not ID.fullmatch(s.id) or s.id in self._by_id:
                raise ValueError("a source needs an id of its own, letters, digits, - and _ only")
            else:
                self._by_id[s.id] = s

    def all(self) -> list[Source]:
        return list(self._by_id.values())

    def get(self, source_id: str) -> Source:
        s = self._by_id.get(source_id)
        if s is None:       # the same words whether it is hidden, elsewhere or made up
            raise ToolError("There is no file with that id here. Use list_files to see the files of this campaign.")
        return s

    def client_only(self) -> Library:
        out = Library.__new__(Library)
        out.held_back = dict(self.held_back)
        out._by_id = {k: s for k, s in self._by_id.items() if s.from_client}
        return out


_PAGE_MARK = re.compile(r"^\[page (\d+)\]\n", re.M)


def text_pages(text: str, pages: int | None = None) -> tuple[Page, ...]:
    """A text as pages: by its own `[page n]` marks when it has a page count, else in pieces cut at a line end."""
    if pages:
        bits, out = _PAGE_MARK.split(text), [""] * pages
        for n, words in zip(bits[1::2], bits[2::2]):
            if 1 <= int(n) <= pages:
                out[int(n) - 1] += words.strip()
        if any(out):
            return tuple(Page(t) for t in out)
    out = []
    while text:
        end = len(text) if len(text) <= PAGE_CHARS else (text.rfind("\n", PAGE_CHARS // 2, PAGE_CHARS) + 1 or PAGE_CHARS)
        out.append(Page(text[:end]))
        text = text[end:]
    return tuple(out) or (Page(),)


def from_materials(scope: Scope, reply: dict, file: Callable[[str], bytes] | None = None) -> list[Source]:
    """The host's GET .../materials answer (crates/napkin-host/src/ops/materials.rs) as sources. The caller asked for
    this scope's own brief; the host has already left out what is Internal only."""
    mine = dict(tenant=scope.tenant, client=scope.client, campaign=scope.campaign, internal=False, from_client=True)
    out = []
    if reply.get("asked"):
        out.append(Source("asked", "What was asked for", "brief", text_pages("\n\n".join(reply["asked"])), **mine))
    for m in reply.get("materials") or []:
        text, kind, note = m.get("text") or "", m.get("media_type") or "", None
        if kind.startswith("image/") and m.get("viewed") and file:
            pages = (Page(m.get("caption") or "", (kind, lambda i=m["id"]: file(i))),)
        else:
            pages = text_pages(text, m.get("pages"))
            if not text:
                note = "No words could be read in it."
            elif m.get("truncated"):
                note = "It is longer than could be read: only its first part is here."
        out.append(Source(m["id"], m["name"], "picture" if kind.startswith("image/") else "document", pages, note=note, **mine))
    return out

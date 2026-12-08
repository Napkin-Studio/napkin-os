# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""Keep as is, per part (features/multi-user-sync.clan, the field picker): a brief
holds each part a person keeps as its own `field_locks.<key>` entry, so two people
holding two parts never undo each other (baseline A3, C4: the whole `locked_fields`
list was written back and one lock was lost 50 times in 50). The middleware reads
both: the map, over an older brief's list."""

from napkin.brief.fields import locked, locked_keys


def test_the_older_list_is_still_read():
    data = {"locked_fields": ["audience", "objectives"]}
    assert locked_keys(data) == {"audience", "objectives"}
    assert locked(data, "audience")
    assert locked(data, "objectives.business"), "a part under a held key is held"
    assert not locked(data, "insight")


def test_a_key_in_the_map_says_it_for_that_part():
    data = {"locked_fields": ["audience", "objectives"],
            "field_locks": {"audience": {"on": False, "at": "2026-12-08T10:00:00Z"},
                            "insight": {"on": True, "at": "2026-12-08T10:00:01Z"}}}
    assert locked_keys(data) == {"objectives", "insight"}
    assert not locked(data, "audience"), "unlocked in the map, though the older list holds it"
    assert locked(data, "insight")


def test_eight_people_holding_eight_parts_are_eight_locks():
    keys = ["background", "objectives", "audience", "insight", "job", "barrier", "objection", "tone_and_world"]
    data = {"field_locks": {k: {"on": True} for k in keys}}
    assert locked_keys(data) == set(keys)


def test_a_malformed_value_holds_nothing():
    assert locked_keys({"locked_fields": "audience", "field_locks": ["insight"]}) == set()
    assert locked_keys({"field_locks": {"insight": "yes"}}) == set()
    assert locked_keys({"field_locks": {"insight": True}}) == {"insight"}

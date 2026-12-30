"""The Set's part of the harness (features/producer-run-host.clan): tools over the Set engine, the workspace that keeps
the run's own copy of the set, and the set workflow.

    engine.py     the Set engine in a Node worker (worker/main.ts), over JSON lines
    workspace.py  the run's copy of the set; every change through the engine's pin check, all of it or none
    tools.py      the Set tools: reads, try_change, change_set (Builder), write_needs (Reader)
    workflow.py   needs (Reader, Checker, the person's approval), then the six stages, then a last review
    run.py        a run from the command line: python -m producer run set ..."""

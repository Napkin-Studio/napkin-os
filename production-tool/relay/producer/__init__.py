"""The harness: Claude works freely inside each step of a workflow our own code runs (features/producer-harness.clan).

Claude never touches anything itself. It asks for a tool; our code decides whether that is allowed, runs it and hands
back the result. The relay imports producer.runs alone (its /producer/runs routes, which start a run in its own ECS task);
the rest runs in that task (python -m producer serve), on the command line and in tests (features/producer-run-host.clan).

    sources.py   what may be read: this campaign's files and its own brand, never what is Internal only
    tools.py     a tool, and the gate every call passes
    shared.py    the tools every workflow has
    limits.py    money, time and steps: the worst cost is held before a call is made
    record.py    everything that happened, in order; also how a run carries on after a crash
    store.py     where the record is kept: a folder (flock) or the run's prefix in S3 (one object an event, If-None-Match)
    model.py     one turn of Claude with tools, over the relay's own model port
    session.py   the loop: one role's conversation in one step
    workflow.py  steps, gates, approvals, the Checker's and the Critic's rounds
    show.py      a record in plain words: python -m producer show <run folder>
    set/         the Set's tools, workspace and workflow over the Set engine in Node (python -m producer run set)
    serve.py     the run task: python -m producer serve <prefix> (and --self-test, no model)
    runs.py      the relay's side: start, state, answer, stop, and the sweep's rule for a task that died
    host.py      the names both share: a run's prefix and its marker

What a kind of work (a set, a film) brings, and nothing else:

    tools      Tool(name, description, input, effect, roles, run), effect being "read", "change" or "spend".
               run(ctx, args) returns Result(data). A tool never writes: a change is returned as Result(ops=[...]) and
               the harness makes it. A "spend" tool also has price(ctx, args), its worst cost in USD, sends ctx.key to
               the provider as its idempotency key, and may have found(ctx, key) -> Result | None for after a crash.
    workspace  an object with version(), view(), effects(ops), apply(ops, key, version), applied(key):
               see workflow.Workspace.
    workflow   Workflow(name, steps): each Step has its maker, task and tools, a gate (our code, returns Measures),
               and may have an Approval and a Review.
"""

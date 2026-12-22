"""The harness: Claude works freely inside each step of a workflow our own code runs (features/producer-harness.clan).

Claude never touches anything itself. It asks for a tool; our code decides whether that is allowed, runs it and hands
back the result. Nothing in the relay imports this package yet: it is used from the command line and from tests.

    sources.py   what may be read: this campaign's files and its own brand, never what is Internal only
    tools.py     a tool, and the gate every call passes
    shared.py    the tools every workflow has
    limits.py    money, time and steps: the worst cost is held before a call is made
    record.py    everything that happened, on disk, in order; also how a run carries on after a crash
    model.py     one turn of Claude with tools, over the relay's own model port
    session.py   the loop: one role's conversation in one step
    workflow.py  steps, gates, approvals, the Checker's and the Critic's rounds
    show.py      a record in plain words: python -m producer show <run folder>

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

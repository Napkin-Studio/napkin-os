"""The idea engine behind Ideation (docs/contracts/ideation.md): the board's agents, the campaigns built from its themes, develop (the
worlds, their checks and the blind judge), the gates, look-ups, pictures and the spend. It began as the Territory tool
(features/territory-tool.clan); Territories itself was removed (features/territories-removal.clan) and the package keeps its name.

Every model call goes through an injected ``llm`` callable, so it runs offline in tests; in the middleware the calls go through the spend
module, which names the cap before the first paid call. Run tests from ``engine/``: ``PYTHONPATH=. python3 -m pytest -q territory/tests``.
"""

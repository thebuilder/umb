---
'@thebuilder/umbraco-cli': minor
'@thebuilder/umbraco-browse': minor
---

Fewer commands with clearer names:

- `umb edit` is now part of `umb set`: `umb set document-type article name=Story`. `umb get document-type article` reads one.
- `umb call` is now part of `umb api`: `umb api GetRedirectManagement take=5` runs it, and `--help` after an operation explains it.
- `--plan <id>` is enough to go ahead with a plan. `--yes` is only for going ahead without one.

The old commands say what to run instead.

New: `umb doctor` checks the setup, also whether the agent skill fits this version, and says how to fix it, `umb open` opens an item in the backoffice or as visitors see it, an error is JSON with `--json`, and a person at a terminal hears about a new version at most once a day.

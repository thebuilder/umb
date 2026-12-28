# Agents

`@thebuilder/umbraco-cli` is a Node command, `umb`, for the Umbraco Management and Delivery APIs.

- No runtime dependencies. Node's own `http`, `util.parseArgs` and `node:test` are enough.
- Don't hardcode what the site can tell us. Operations, bodies and value formats come from its API documents
  (`src/catalog.ts`). A new command is worth it only when it saves an agent several calls or a known trap.
- Every write goes through `apply` in `src/plan.ts`, and every request through `Client.request`, which checks
  the access level. Don't add a way around either.
- Umbraco's PUT replaces the whole entity. Read it, `project` it onto the PUT schema, change it, send it all.
- Data goes to stdout through `print` in `src/output.ts`, notes and errors to stderr. A command that reads
  gives `print` the data and a way to write it, so `--json` and `--pick` always work.
- Errors say what to do next, and keep Umbraco's field errors.
- Update `src/help.ts`, `skill/SKILL.md` and `README.md` with the command they describe.
- Run `npm run typecheck`, `npm test`, and `npm run e2e` on Umbraco 17, 18 and 19 for changes to requests.
- No em dashes, no marketing words. No Claude co-author trailers in commits or pull requests.

# Agents

A pnpm workspace with Turborepo. Run `pnpm verify` before you push.

- `packages/cli`: `@thebuilder/umbraco-cli`, the `umb` command for the Umbraco Management and Delivery APIs.
- `packages/browse`: `@thebuilder/umbraco-browse`, a terminal browser for people. `umb browse` starts it.
- `apps/docs`: the docs site, built with `@thebuilder/umbraco-docs` and Blume.

A change to a package needs a changeset (`pnpm changeset`). Both packages always get the same version. No em dashes, no marketing words. No Claude
co-author trailers in commits or pull requests.

## packages/cli

- No runtime dependencies. Node's own `http`, `util.parseArgs` and `node:test` are enough.
- Don't hardcode what the site can tell us. Operations, bodies and value formats come from its API documents
  (`src/catalog.ts`). A new command is worth it only when it saves an agent several calls or a known trap.
- Every write goes through `apply` in `src/plan.ts`, and every request through `Client.request`, which checks
  the access level. Don't add a way around either.
- Umbraco's PUT replaces the whole entity. Read it, `project` it onto the PUT schema, change it, send it all.
- Data goes to stdout through `print` in `src/output.ts`, notes and errors to stderr. A command that reads
  gives `print` the data and a way to write it, so `--json` and `--pick` always work.
- Errors say what to do next, and keep Umbraco's field errors.
- Update `src/help.ts`, `skills/umbraco-cli/SKILL.md` and `README.md` with the command they describe.
- `npx skills add thebuilder/umbraco-cli` finds the skill in `packages/cli/skills`, because the repository has
  none in its root. Don't add a `SKILL.md` or a `skills` folder there.
- Run `pnpm e2e` on Umbraco 17, 18 and 19 for changes to requests.

## packages/browse

- `src/site.ts` holds every request it makes. It changes content only through the CLI's `set` and `publish`, with a
  plan that a person has seen and accepted.
- `src/editors.ts` says how a data type is edited and stored. An editor that is not there is left to the backoffice.
- `src/page.ts` turns values into lines, `src/app.ts` has the state, the drawing and the keys.
- [tui](https://github.com/vercel-labs/tui) is experimental, so its version is exact. It depends on a 587 MB
  compiler that we don't use: `pnpm-workspace.yaml` leaves it out and the build bundles tui into `dist`, so it
  must stay a dev dependency.
- Content is untrusted text. Pass it through `clean` before it is drawn.
- Tests press keys in tui's test app against a small HTTP server, and read the screen.

## apps/docs

- `pnpm exec turbo run dev --filter=@thebuilder/umbraco-cli-docs` starts it.
- The landing page's terminal runs the real `umb` and `umb browse` in a web worker. `demo/node` has the parts of
  Node they use, and `demo/server.ts` answers as Umbraco would, over the content in `demo/site.json`. When a package
  starts using something new from Node or another endpoint, add it there. The docs' tests run both.
- `content/(reference)/commands.md` is written from `packages/cli/src/help.ts`. After a change to the help, run
  `pnpm --filter @thebuilder/umbraco-cli-docs generate:reference`.
- The tool is called umb, in lowercase also at the start of a sentence, or the CLI after that. Where a reader needs to know what it is,
  add "a CLI for Umbraco". Don't call it Umbraco CLI, which is Umbraco's own tool (`umbraco`). `umbraco-cli` is only the package and the repository.
- When a command changes, update the guides in `content` too. Keep them short, without eyebrows above headings,
  card grids or emoji.

# umb

A CLI for Umbraco. Work with a site from the command line, through its Management and Delivery APIs. For Umbraco
17, 18 and 19. Nothing is installed in Umbraco.

| Package | Command | For |
| --- | --- | --- |
| [`@thebuilder/umbraco-cli`](packages/cli) | `umb` | Coding agents, scripts and people. Reads and changes anything the APIs can. |
| [`@thebuilder/umbraco-browse`](packages/browse) | `umb browse` | People. The content tree, pages and search on one screen. |

```bash
npm install --global @thebuilder/umbraco-cli
umb login https://localhost:44300
npx skills add thebuilder/umbraco-cli    # optional, a skill for your agent
```

The [CLI's README](packages/cli#readme) has the setup, the commands and the access levels. The docs site is in
[`apps/docs`](apps/docs).

## Work on it

It is a pnpm workspace with Turborepo. Use Node.js 24, because `umb browse` needs it.

```bash
corepack enable
pnpm install
pnpm verify    # typecheck, test and build
pnpm e2e       # changes the site in UMBRACO_BASE_URL, so use one you can throw away
```

### Release

1. Run `pnpm changeset` in a pull request that changes a package. It asks which packages and how much.
2. When you want to release, run `pnpm changeset version`, which sets the versions and changelogs, and merge that.
3. Run the Publish workflow. It publishes every version that npm does not have yet, and tags it.

The workflow uses npm's trusted publishing, so there is no token. npm can only trust it for a package that
exists. Publish each package once by hand with `pnpm --filter <package> publish`, then add `publish.yml` in this
repository as its trusted publisher on npmjs.com.

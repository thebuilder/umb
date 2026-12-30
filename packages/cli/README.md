# umb - CLI for Umbraco

umb works with an Umbraco site from the command line: content, media, document types, data types and
everything else in the Management and Delivery APIs. It is for coding agents and for a person at a terminal.

It needs Node.js 22.21 or later and Umbraco 17, 18 or 19. Nothing is installed in Umbraco.

## Set up

1. In the backoffice, go to Users and create an API user. Put it in a group that may do what the agent
   should do, and add client credentials to it.
2. In your project, sign in:

   ```bash
   npm install --global @thebuilder/umb
   umb login https://localhost:44300
   ```

   The credentials are saved for your user, outside the project. `umb.json` gets the address and can be
   committed.
3. If you want, add the skill for your agent:

   ```bash
   npx skills add thebuilder/umb
   ```

   With it your agent knows the commands from the start. Without it, it can find its way with `umb help` and
   `umb skill`, which prints the same guide.

For CI and cloud agents, set `UMBRACO_BASE_URL`, `UMBRACO_CLIENT_ID` and `UMBRACO_CLIENT_SECRET` instead of
signing in, all three. `UMBRACO_API_KEY` is the Delivery API key and `UMBRACO_ACCESS` the access level, which is
`read` without it unless the site is on `localhost`.

## Use it

```bash
umb schema                        # the whole content model, one line per property
umb find harbour
umb get /articles/harbour-mornings
umb set /articles/harbour-mornings title="Harbour evenings"
```

The last command shows what it would change, and asks:

```
Update document "Harbour mornings" (e0000000-0000-0000-0000-000000000003)
on local (https://localhost:44300)

values[title].value
  - "Harbour mornings"
  + "Harbour evenings"

Do it? [y/N]
```

Without a terminal, as in most agents and scripts, or with `--no-input`, it does not ask. It prints the plan and its id, and nothing changes until
you run the command again with `--plan <id>`. That stops if the content changed in between. For `umb api` the plan covers
only what you send. A script that should go ahead without a plan needs `--yes`: a command that only shows its plan also
ends with exit code 0. `--json` gives the plan and the result as JSON.

In a terminal the output has colours, columns and a pager. Elsewhere it is compact text, or JSON from `get`,
`api` and `delivery`. `--json` gives JSON from every command that reads or writes.

`umb help` lists the commands and `umb help set` explains one.

Many changes can go in one file, with one plan for all of them:

```bash
umb batch changes.txt
```

```
set /articles/harbour-mornings title="Harbour evenings" --publish
create article --parent /articles/ --name "Third" title="Third"
trash /articles/first
```

When one line cannot run, nothing is changed. The lines can also come from stdin, with `umb batch -`.

For blocks there is `umb block`, which keeps the parts of a block value in step:

```bash
umb block list /blocks sections
umb block add /blocks sections heroBlock heading="Hello" --before 1
```

On Umbraco 19 it also puts blocks in the library, and shows library items on other pages.

`umb history` lists the versions of a page and what each one changed. `umb rollback` goes back to one:

```bash
umb history /articles/first
umb rollback /articles/first 3
```

## Types and everything else with an id

```bash
umb type create event heading=Textstring date="Date Picker" --required heading
umb type add article byline=Textstring --group Author
umb type allow home event
umb get document-type article
umb set document-type article 'properties[alias=title].name=Heading'
```

## When something is wrong

`umb doctor` checks `umb.json`, the site, your sign-in, the APIs and the installed versions, and says how to fix what is wrong. At a terminal,
The CLI tells you at most once a day about a new version. `NO_UPDATE_NOTIFIER=1` turns that off.

`umb open <id or path>` opens an item in the backoffice, or with `--published` as visitors see it.

## Any operation

`umb api` reads the API documents from your site, so it knows the operations of your version and of the
packages you installed.

```bash
umb api redirect                      # search
umb api GetRedirectManagement --help  # its parameters and body
umb api GetRedirectManagement take=5
```

Umbraco serves no API documents in ASP.NET's `Production` environment. The CLI then uses a list it carries
for that major version, which leaves out packages.

## Several sites

```json
{
  "default": "local",
  "sites": { "local": "https://localhost:44300", "live": "https://cms.example.com" }
}
```

`umb status --site live` uses another one for one command. `umb use live` switches for you in this project, until you
switch again, and `umb use` shows a list to pick from. Agents don't follow: they use the default, or `--site`.

In a project without `umb.json`, the CLI asks which of the sites you are signed in to it should use.

Credentials belong to an address, so editing `umb.json` cannot
send them somewhere else.

## Access

Each site has an access level: `read`, `write`, `delete` or `admin`. Sites on `localhost` start with `delete`, others
with `read`. `write` includes moving to the recycle bin. `umb access write --site live` changes it and asks a person at a terminal to confirm.

This stops mistakes, not a determined agent that can read your files. The API user's permissions in Umbraco
are the real limit, so give it its own user group.

On `localhost` the CLI accepts ASP.NET's development certificate without checking it. Everywhere else the
certificate must be valid, and plain http is refused.

## Browse

[`@thebuilder/umb-browse`](https://www.npmjs.com/package/@thebuilder/umb-browse) adds `umb browse`: the
content tree, pages, search and simple edits on one screen, for a person. It is a package of its own and needs Node.js 24.

```bash
npm install --global @thebuilder/umb-browse
umb browse
```

## If you installed it as umbraco-cli

Until version 0.5.0 the packages were called `@thebuilder/umbraco-cli` and `@thebuilder/umbraco-browse`. Remove them
first, because the old and the new package both have the `umb` command. Your sites and sign-ins stay.

```bash
npm uninstall --global @thebuilder/umbraco-cli @thebuilder/umbraco-browse
npm install --global @thebuilder/umb
```

## Work on it

See the [repository](https://github.com/thebuilder/umb#work-on-it). `node scripts/catalog.mjs` rebuilds the
bundled API lists when a new Umbraco major comes out.

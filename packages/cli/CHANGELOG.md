# @thebuilder/umb

## 0.6.3

### Patch Changes

- 7f7c76c: `umb use` sticks in the home folder. Before, every command there asked for the site again. Projects below the home folder and agents don't follow the choice. `umb use <address>` also works in a folder without `umb.json`.

## 0.6.2

### Patch Changes

- e368bdc: The READMEs and `umb doctor` no longer mention the old package names.

## 0.6.1

### Patch Changes

- d23683f: The READMEs say how to move from the old packages, `@thebuilder/umbraco-cli` and `@thebuilder/umbraco-browse`.

## 0.6.0

### Minor Changes

- d5e42ac: The tool is now called umb, a CLI for Umbraco. The packages were `@thebuilder/umbraco-cli` and `@thebuilder/umbraco-browse`: remove those first, because both have the `umb` command. The skill is now called `umb` too, and `umb doctor` says how to replace the old one. Your sites and sign-ins stay.

## 0.5.0

### Minor Changes

- 0fe3505: `umb batch --continue-on-error` does the other lines when one fails. It ends with what failed and a command that tries only those lines again. A line that made an item and then could not publish it is left out of that, so nothing is made twice.

## 0.4.0

### Minor Changes

- 65eed88: `umb batch` makes many changes with one plan. Each line of a file, of stdin or of the argument is an ordinary command. It checks every line before the first change, does not overwrite what somebody else changed in the meantime, and can go on from the line where it stopped.
  
  `umb set` and `umb rollback` with `--publish` publish a draft that has the asked content already, and the plan of `umb api` notices when somebody else changed what it replaces.
- a7d19e1: Three additions:
  
  - `umb block` works with library items on Umbraco 19. `add` takes a library item, `share` moves a block to the library and `unshare` takes it out again. `umb block list` shows blocks from the library, which it left out before.
  - `umb type create`, `umb type add` and `umb type allow` make document types and properties from names, without ids or JSON.
  - `umb history` shows the versions of a page and what each one changed, and `umb rollback` goes back to one.

## 0.3.1

### Patch Changes

- 5a385fd: `umb api` is easier to read in a terminal: the groups stand in columns under each API, and `--help` for an operation puts the fields of a long body on lines of their own. A program or an agent gets one short line for each API.

## 0.3.0

### Minor Changes

- 92d187f: `umb use` switches to another site in `umb.json`, for you in that project. Agents stay on the default. In a project without `umb.json`, a person at a terminal picks one of the sites they are signed in to. In `umb browse`, `u` switches site.
- c65533a: Fewer commands with clearer names:
  
  - `umb edit` is now part of `umb set`: `umb set document-type article name=Story`. `umb get document-type article` reads one.
  - `umb call` is now part of `umb api`: `umb api GetRedirectManagement take=5` runs it, and `--help` after an operation explains it. Without `--help` the id alone now runs it too.
  - `--plan <id>` is enough to go ahead with a plan. `--yes` is only for going ahead without one.
  
  The old commands say what to run instead.
  
  New: `umb doctor` checks the setup and says how to fix it, `umb open` opens an item in the backoffice or as visitors see it, `--json` also works for writes and errors, and a person at a terminal hears about a new version at most once a day.
  
  Fixed:
  
  - `umb login` keeps the name of a site that is in `umb.json`, and asks before it gives a name to another address.
  - `umb trash` refuses `--culture`, which it ignored. It always takes every language.
  - `umb get --culture` shows only that language, and `title@en-us` finds `en-US`.
  - The plan of an upload covers values that are read from files.
  - An agent in a terminal is never asked, gets no pager, and cannot raise its own access.
  - On Windows, two `umb` commands at the same time no longer fail over a saved file that the other one reads.

## 0.2.0

### Patch Changes

- A plan also covers the old values, so `--yes --plan <id>` stops when somebody else changed the same value after the plan was made.

## 0.1.2

### Patch Changes

- Paths such as `/articles/first` work on a site whose Delivery API is private or off. `umb status` no longer blames a saved API key that isn't there.

## 0.1.1

### Patch Changes

- `umb edit` stops with an error when Umbraco saves a type but leaves out what was added, such as a group without properties.

# @thebuilder/umb-browse

## 0.6.3

### Patch Changes

- Updated dependencies [7f7c76c]
  - @thebuilder/umb@0.6.3

## 0.6.2

### Patch Changes

- e368bdc: The READMEs and `umb doctor` no longer mention the old package names.
- Updated dependencies [e368bdc]
  - @thebuilder/umb@0.6.2

## 0.6.1

### Patch Changes

- d23683f: The READMEs say how to move from the old packages, `@thebuilder/umbraco-cli` and `@thebuilder/umbraco-browse`.
- Updated dependencies [d23683f]
  - @thebuilder/umb@0.6.1

## 0.6.0

### Minor Changes

- d5e42ac: The tool is now called umb, a CLI for Umbraco. The packages were `@thebuilder/umbraco-cli` and `@thebuilder/umbraco-browse`: remove those first, because both have the `umb` command. The skill is now called `umb` too, and `umb doctor` says how to replace the old one. Your sites and sign-ins stay.

### Patch Changes

- Updated dependencies [d5e42ac]
  - @thebuilder/umb@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [0fe3505]
  - @thebuilder/umbraco-cli@0.5.0

## 0.4.0

### Patch Changes

- a7d19e1: A section with many pages opens faster. `umb browse` reads the first 50, shows the list at its full length, and reads the rest as it comes on screen. A search result or a link deep in a long list goes straight to its place. Before, it could give up after the first thousand.
- Updated dependencies [65eed88]
- Updated dependencies [a7d19e1]
  - @thebuilder/umbraco-cli@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [5a385fd]
  - @thebuilder/umbraco-cli@0.3.1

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

### Patch Changes

- Updated dependencies [92d187f]
- Updated dependencies [c65533a]
  - @thebuilder/umbraco-cli@0.3.0

## 0.2.0

### Minor Changes

- `e` edits text, numbers, dates and choices, and shows the old and the new value before it saves a draft. `p` publishes. Enter on a file or a web address opens it in the browser.

### Patch Changes

- Updated dependencies
  - @thebuilder/umbraco-cli@0.2.0

## 0.1.1

### Patch Changes

- Uses `@thebuilder/umbraco-cli` 0.1.1.

---
'@thebuilder/umbraco-cli': minor
---

Three additions:

- `umb block` works with library items on Umbraco 19. `add` takes a library item, `share` moves a block to the library and `unshare` takes it out again. `umb block list` shows blocks from the library, which it left out before.
- `umb type create`, `umb type add` and `umb type allow` make document types and properties from names, without ids or JSON.
- `umb history` shows the versions of a page and what each one changed, and `umb rollback` goes back to one.

# Umbraco Browse

Browse an Umbraco site in the terminal: the content tree on the left, the page on the right, and search. It
shows drafts, follows pickers by name, and reads blocks in their layout order. You can change simple values and
publish.

It needs Node.js 24 or later and Umbraco 17, 18 or 19.

```bash
npx @thebuilder/umb login https://localhost:44300    # once
npx @thebuilder/umb-browse
```

It uses the sites and sign-in of [umb](https://www.npmjs.com/package/@thebuilder/umb). `--site live`
picks another site in `umb.json`. Installed globally next to the CLI, it also starts with `umb browse`.

Until version 0.5.0 this package was called `@thebuilder/umbraco-browse`. Remove that one before you install this.

| Key | |
| --- | --- |
| up, down | move, or scroll the page |
| right, left | open and close, or go to the page and back |
| enter | go to the page, or follow the link you are on. A file or a web address opens in your browser |
| `e` | edit the value you are on |
| `p` | publish the page, in the language on screen |
| backspace | back to where you were |
| `s` | search by name, or paste an address, a backoffice link or an id to go there. `/` and ctrl+k do the same |
| `m` | switch between content, media and the library |
| `l` | next language |
| `o` | open it in the backoffice |
| `c` | copy its id |
| `u` | use another site, until you quit |
| `r` | read it all again |
| `?`, `q` | the keys, quit |

`e` edits text, numbers, yes or no, dates and lists of options. You see the old and the new value before it is saved
as a draft. Blocks, rich text and pickers are left to the backoffice. A site with `read` access cannot be changed:
`umb access write` allows it.

Search starts with the pages you opened last, so `s` and enter goes back to the one before.

`●` is published, `◐` is published with unpublished changes, and `○` is a draft.

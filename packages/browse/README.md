# Umbraco Browse

Browse an Umbraco site in the terminal: the content tree on the left, the page on the right, and search. It
shows drafts, follows pickers by name, and reads blocks in their layout order. It changes nothing.

It needs Node.js 24 or later and Umbraco 17, 18 or 19.

```bash
npx @thebuilder/umbraco-cli login https://localhost:44300    # once
npx @thebuilder/umbraco-browse
```

It uses the sites and sign-in of [`umb`](https://www.npmjs.com/package/@thebuilder/umbraco-cli). `--site live`
picks another site in `umb.json`. Installed globally next to `umb`, it also starts with `umb browse`.

| Key | |
| --- | --- |
| up, down | move, or scroll the page |
| right, left | open and close, or go to the page and back |
| enter | go to the page, or follow the link you are on |
| backspace | back to where you were |
| `/` | search content and media |
| `m` | switch between content, media and the library |
| `l` | next language |
| `o` | open it in the backoffice |
| `r` | read it all again |
| `?`, `q` | the keys, quit |

`●` is published, `◐` is published with unpublished changes, and `○` is a draft.

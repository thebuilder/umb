---
'@thebuilder/umbraco-browse': patch
---

A section with many pages opens faster. `umb browse` reads the first 50, shows the list at its full length, and reads the rest as it comes on screen. A search result or a link deep in a long list goes straight to its place. Before, it could give up after the first thousand.

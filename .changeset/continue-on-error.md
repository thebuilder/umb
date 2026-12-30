---
'@thebuilder/umbraco-cli': minor
---

`umb batch --continue-on-error` does the other lines when one fails. It ends with what failed and a command that tries only those lines again. A line that made an item and then could not publish it is left out of that, so nothing is made twice.

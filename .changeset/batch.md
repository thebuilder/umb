---
'@thebuilder/umbraco-cli': minor
---

`umb batch` makes many changes with one plan. Each line of a file, of stdin or of the argument is an ordinary command. It checks every line before the first change, does not overwrite what somebody else changed in the meantime, and can go on from the line where it stopped.

`umb set` and `umb rollback` with `--publish` publish a draft that has the asked content already, and the plan of `umb api` notices when somebody else changed what it replaces.

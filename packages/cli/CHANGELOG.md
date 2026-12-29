# @thebuilder/umbraco-cli

## 0.1.2

### Patch Changes

- Paths such as `/articles/first` work on a site whose Delivery API is private or off. `umb status` no longer blames a saved API key that isn't there.

## 0.1.1

### Patch Changes

- `umb edit` stops with an error when Umbraco saves a type but leaves out what was added, such as a group without properties.

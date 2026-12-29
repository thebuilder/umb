/** Highlighting for what umb prints: its help, and a change with its plan. Used by ```umb blocks and the landing page, also for commands alone. */
export const umbLanguage = {
  name: "umb",
  scopeName: "source.umb",
  patterns: [
    { match: "^  - .*$", name: "markup.deleted" },
    { match: "^  \\+ .*$", name: "markup.inserted" },
    { match: "^(Update document .*|values\\[.*\\]\\.value)$", name: "markup.bold" },
    // A command: a line of its own, after a prompt or indented as an example.
    {
      begin: "^(\\$ | *)(?=(umb|npm|npx) )",
      end: "$",
      beginCaptures: { 1: { name: "comment" } },
      patterns: [{ match: "(?<= )#(?= ).*$", name: "comment" }, { match: "\\G(umb [a-z]+|npm [a-z]+|npx)", name: "entity.name.function" }, { include: "#parts" }, { match: "'[^']*'", name: "string" }],
    },
    { include: "#parts" },
  ],
  repository: {
    parts: {
      patterns: [
        { match: "\"[^\"]*\"", name: "string" },
        { match: "(?<![\\w-])--[a-z]+(-[a-z]+)*", name: "constant.language" },
        { match: "<[^<>]+>", name: "variable" },
      ],
    },
  },
};

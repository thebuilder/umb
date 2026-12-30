import { defineUmbracoPackage } from "@thebuilder/umbraco-docs";

/** The name with what it is, for page titles and search results, where "umb" alone says too little. */
export const siteTitle = "umb, a CLI for Umbraco";

export const cliPackage = defineUmbracoPackage({
  id: "thebuilder.umbraco-cli",
  name: "umb",
  summary: "A CLI for Umbraco. Read and change content, media and types, for coding agents and for people.",
  links: {
    docs: "https://umbraco-cli.thebuilder.dk",
    npm: "https://www.npmjs.com/package/@thebuilder/umbraco-cli",
    github: "https://github.com/thebuilder/umbraco-cli",
  },
  logo: "/logo-mark.svg",
  compatibility: { umbraco: ">=17 <20" },
  status: "preview",
  categories: ["Developer Tools", "AI"],
});

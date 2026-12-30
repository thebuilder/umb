import { defineUmbracoPackage } from "@thebuilder/umbraco-docs";

/** The name with what it is, for page titles and search results, where "umb" alone says too little. */
export const siteTitle = "umb - CLI for Umbraco";

export const cliPackage = defineUmbracoPackage({
  id: "thebuilder.umb",
  name: "umb",
  summary: "CLI for Umbraco. Read and change content, media and types from the command line, for coding agents and for people.",
  links: {
    docs: "https://umb.thebuilder.dk",
    npm: "https://www.npmjs.com/package/@thebuilder/umb",
    github: "https://github.com/thebuilder/umb",
  },
  logo: "/logo-mark.svg",
  compatibility: { umbraco: ">=17 <20" },
  status: "preview",
  categories: ["Developer Tools", "AI"],
});

import { defineUmbracoPackage } from "@thebuilder/umbraco-docs";

export const cliPackage = defineUmbracoPackage({
  id: "thebuilder.umbraco-cli",
  name: "Umbraco CLI",
  summary: "Read and change an Umbraco site from the command line, for coding agents and for people.",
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

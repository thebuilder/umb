import { docsTheme, packageSoftware } from "@thebuilder/umbraco-docs";
import { pageflock } from "@thebuilder/umbraco-docs/analytics";
import { docsHeader } from "@thebuilder/umbraco-docs/header";
import { defineConfig } from "blume";
import { vercel } from "blume/analytics";
import { umbLanguage } from "./umb-language";
import { cliPackage, siteTitle } from "./umbraco-package";

export default defineConfig({
  title: siteTitle,
  description: cliPackage.summary,
  logo: { image: "/logo-mark.svg", text: cliPackage.name },
  github: { owner: "thebuilder", repo: "umbraco-cli", dir: "apps/docs" },
  content: { root: "content" },
  navigation: {
    // The landing page owns "/", so the Docs tab links to the overview and stays highlighted on every page.
    tabs: [{ label: "Docs", path: "/", href: "/overview" }],
  },
  deployment: { site: cliPackage.links.docs },
  // The cards are drawn into public/og before the build.
  seo: {
    og: { enabled: false },
    // Paints the empty page dark in dark mode while the styles load, instead of white.
    metatags: { "color-scheme": "light dark" },
    // Tells search engines and AI agents what the package is, what it needs and where to get it.
    software: packageSoftware(cliPackage),
  },
  analytics: [vercel(), pageflock("umbraco-cli-thebuilder-dk")],
  integrations: [
    docsHeader(),
    {
      name: "umb-language",
      hooks: { "astro:config:setup": ({ updateConfig }) => void updateConfig({ markdown: { shikiConfig: { langs: [umbLanguage] } } }) },
    },
  ],
  theme: { ...docsTheme },
  agents: { llmsTxt: true },
});

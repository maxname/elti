// @ts-check
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightLinksValidator from "starlight-links-validator";

// elti.sh: a landing page (src/pages) and the documentation (Starlight,
// src/content/docs), in English at the root, in Russian under /ru/ and in
// Simplified Chinese under /zh/.
// Static files only. The optional sandbox pricing flow loads Paddle.js on staging.
export default defineConfig({
  site: "https://elti.sh",
  trailingSlash: "ignore",
  build: { format: "directory" },
  image: { responsiveStyles: false },
  integrations: [
    starlight({
      title: "Elti",
      description: "Open-source SSH client for macOS, Windows, Linux, iOS and Android: hosts, tabs and split panes, SFTP, port forwarding, local shells and Docker, with every secret in an encrypted vault.",
      logo: { src: "./src/assets/icon.webp", alt: "Elti" },
      favicon: "/favicon.png",
      defaultLocale: "root",
      locales: {
        root: { label: "English", lang: "en" },
        ru: { label: "Русский", lang: "ru" },
        // Starlight's own words for it are in src/content/i18n/zh-Hans.json.
        zh: { label: "简体中文", lang: "zh-Hans" },
      },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/maxname/elti" }],
      editLink: { baseUrl: "https://github.com/maxname/elti/edit/main/site/" },
      lastUpdated: false,
      credits: false,
      disable404Route: true,
      customCss: ["./src/styles/fonts.css", "./src/styles/tokens.css", "./src/styles/docs.css"],
      head: [
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" } },
        { tag: "meta", attrs: { name: "theme-color", content: "#121017" } },
      ],
      components: {
        Head: "./src/components/starlight/Head.astro",
        ThemeProvider: "./src/components/starlight/ThemeProvider.astro",
        ThemeSelect: "./src/components/starlight/ThemeSelect.astro",
        LanguageSelect: "./src/components/starlight/LanguageSelect.astro",
        SiteTitle: "./src/components/starlight/SiteTitle.astro",
      },
      expressiveCode: {
        themes: ["github-dark-default"],
        styleOverrides: {
          borderRadius: "8px",
          borderColor: "rgba(255, 255, 255, 0.08)",
          codeFontFamily: "var(--sl-font-mono)",
          uiFontFamily: "var(--sl-font)",
          codeBackground: "rgba(0, 0, 0, 0.36)",
          frames: { editorTabBarBackground: "rgba(255, 255, 255, 0.05)", terminalTitlebarBackground: "rgba(255, 255, 255, 0.05)", frameBoxShadowCssValue: "none" },
        },
      },
      sidebar: [
        {
          label: "Start",
          translations: { ru: "Начало", "zh-Hans": "开始" },
          items: [
            { slug: "docs" },
            { slug: "docs/install" },
            { slug: "docs/compare" },
            { slug: "docs/mobile" },
          ],
        },
        {
          label: "Using Elti",
          translations: { ru: "Работа с Elti", "zh-Hans": "使用 Elti" },
          items: [
            { slug: "docs/hosts" },
            { slug: "docs/terminal" },
            { slug: "docs/environments" },
            { slug: "docs/files" },
            { slug: "docs/port-forwarding" },
            { slug: "docs/snippets" },
            { slug: "docs/keys" },
            { slug: "docs/vault" },
            { slug: "docs/sync" },
            { slug: "docs/settings" },
          ],
        },
        {
          label: "Agents",
          translations: { ru: "Агенты", "zh-Hans": "智能体" },
          items: [{ slug: "docs/cli" }],
        },
        {
          label: "Reference",
          translations: { ru: "Справка", "zh-Hans": "参考" },
          items: [
            { slug: "docs/security" },
            { slug: "docs/shortcuts" },
            { slug: "docs/errors" },
            { slug: "docs/faq" },
          ],
        },
      ],
      // Starlight does not validate links to standalone pages in src/pages.
      plugins: [starlightLinksValidator({ errorOnLocalLinks: true, exclude: ["/download/", "/ru/download/", "/zh/download/", "/pricing/", "/ru/pricing/", "/zh/pricing/"] })],
    }),
  ],
});

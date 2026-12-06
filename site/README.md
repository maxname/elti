# elti.sh

The site of Elti: a landing page and the documentation, in English (at the root), Russian (under `/ru/`) and Simplified Chinese (under `/zh/`). Astro with Starlight, static files only: no server, no functions, no third-party scripts.

```bash
pnpm install --frozen-lockfile   # at the repository root; the lockfile is shared
pnpm --dir site build            # → site/dist
pnpm --dir site dev              # live preview
```

Node 24 (`.node-version`). Building needs neither Rust nor Tauri. The build also checks every internal link (starlight-links-validator).

The download page reads `release-info.json` from GitHub Releases. Older releases use `latest.json` and `SHA256SUMS`. An optional `GITHUB_TOKEN` enables the GitHub API as a fallback and supplies file sizes and signing notes for older releases. The build fails if release data is unavailable after retries. For local builds and CI without network access, use `ELTI_RELEASE_FIXTURE=1 pnpm --dir site build` to use the bundled snapshot.

## Where things are

| Path | What is there |
| --- | --- |
| `src/pages/index.astro`, `src/pages/ru/index.astro`, `src/pages/zh/index.astro` | The landing page, one component (`src/components/landing/`) in three languages |
| `src/i18n/landing.ts` | The landing page's words, and the languages: their tags, paths and share pictures |
| `src/content/docs/docs/`, `src/content/docs/ru/docs/`, `src/content/docs/zh/docs/` | The documentation, one Markdown file per page in each language |
| `src/content/i18n/zh-Hans.json` | Starlight's own words in Chinese (its built-in ones are filed under zh-CN) |
| `src/styles/tokens.css` | The app's design tokens (from `src/styles.css` of the app) and the sanded ground |
| `src/components/starlight/` | Starlight overrides: dark only, the EN / RU / 中文 switch, the title, the share picture |
| `src/assets/screens/` | Screenshots of the real app, in each language |
| `screens/` | What makes them (not part of the build) |
| `src/reference/` | Readers of the app's sources for the pages made from them: settings, shortcuts, `elti` and MCP, error messages; and the Docs check |
| `src/components/reference/` | The components those pages show them with |
| `scripts/docs-check.ts` | The Docs check of a pull request |
| `test/` | Tests of the readers and the Docs check (`pnpm --dir site test`), with fixtures |

## Screenshots of the app

`screens/main.tsx` renders the app's own interface (`src/App.tsx` at the root) with the Tauri API stubbed and demo data in the vault; `screens/shoot.mjs` serves it with the app's Vite, shoots each scene in headless Chromium in every language and saves WebP into `src/assets/screens/`, replacing a picture only when it changed noticeably:

```bash
pnpm --dir site screenshots              # all scenes (CHROME=/path/to/chromium if none is found)
pnpm --dir site screenshots files keys   # some
CHROME=/path/to/chromium node site/screens/og.mjs   # the share pictures in public/
```

## Keeping it in step with the app

Some pages are made from the app's sources at build time, the rest is written by hand, and a check on each pull request says when the site should change with it. How it all works: [CONTRIBUTING.md](../CONTRIBUTING.md#the-site).

Terms follow `docs/i18n-glossary.md`.

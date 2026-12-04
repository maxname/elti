# elti.sh

The site of Elti: a landing page and the documentation, in English (at the root) and Russian (under `/ru/`). Astro with Starlight, static files only: no server, no functions, no third-party scripts.

```bash
pnpm install --frozen-lockfile   # at the repository root; the lockfile is shared
pnpm --dir site build            # → site/dist
pnpm --dir site dev              # live preview
```

Node 24 (`.node-version`). Building needs neither Rust nor Tauri. The build also checks every internal link (starlight-links-validator).

## Where things are

| Path | What is there |
| --- | --- |
| `src/pages/index.astro`, `src/pages/ru/index.astro` | The landing page, one component (`src/components/landing/`) in two languages |
| `src/i18n/landing.ts` | The landing page's words |
| `src/content/docs/docs/`, `src/content/docs/ru/docs/` | The documentation, one Markdown file per page in each language |
| `src/styles/tokens.css` | The app's design tokens (from `src/styles.css` of the app) and the sanded ground |
| `src/components/starlight/` | Starlight overrides: dark only, the EN/RU switch, the title, the share picture |
| `src/assets/screens/` | Screenshots of the real app, in each language |
| `screens/` | What makes them (not part of the build) |

## Screenshots of the app

`screens/main.tsx` renders the app's own interface (`src/App.tsx` at the root) with the Tauri API stubbed and demo data in the vault; `screens/shoot.mjs` serves it with the app's Vite, shoots each scene in headless Chromium in both languages and saves WebP into `src/assets/screens/`:

```bash
CHROME=/path/to/chromium pnpm --dir site screens            # all scenes
CHROME=/path/to/chromium pnpm --dir site screens files keys  # some
CHROME=/path/to/chromium node site/screens/og.mjs           # the share pictures in public/
```

Facts on the site come from the app's README and code; when the app changes, change the page that describes it.

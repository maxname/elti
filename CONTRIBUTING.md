# Contributing to Elti

How to build and test the app is in the [README](README.md#building). This file is about keeping the rest in step with the code: the site and its documentation.

## The site

[elti.sh](https://elti.sh) is the landing page and the documentation, in English (at the root), Russian (under `/ru/`) and Simplified Chinese (under `/zh/`), built with Astro and Starlight from `site/`. Cloudflare Pages builds it from `main`. [`site/README.md`](site/README.md) says where everything is.

```bash
pnpm install --frozen-lockfile   # at the root; one lockfile for the app and the site
pnpm --dir site dev              # live preview
pnpm --dir site build            # what CI and Cloudflare run; checks every internal link
pnpm --dir site test             # the generators and the Docs check
```

### What follows the code by itself

These parts of the docs are made from the app's sources at build time. Change the code and they change with it; there is nothing to copy.

| On the site | Made from |
| --- | --- |
| [Settings](https://elti.sh/docs/settings/): each setting, its values and default | `DEFAULT_SETTINGS` in `src/lib/api.ts`, the ranges of `normalised()` in `crates/sshterm-core/src/settings.rs`, the words of the Settings window in `src/locales/*.json` |
| [Keyboard shortcuts](https://elti.sh/docs/shortcuts/) | `src/lib/shortcuts.ts`, the one list of keys the app itself answers to, and `shortcuts` in `src/locales/*.json` |
| [The elti command and MCP](https://elti.sh/docs/cli/): commands, arguments, tools | the clap definitions in `crates/elti-cli/src/main.rs` and the `#[tool]` functions in `crates/elti-cli/src/mcp.rs` |
| [Error messages](https://elti.sh/docs/errors/) | `errors` in `src/locales/*.json` and `REMEDIES` in `src/lib/errors.ts` |

The readers are in `site/src/reference/`, the components that show them in `site/src/components/reference/`. Some things they cannot know and you tell them:

- **A new setting**: which words of the Settings window name it, in `SETTING_DOCS` (`site/src/reference/settings.ts`). Until then the page lists it by its name.
- **A new or reworded command, argument or MCP tool**: its Russian and Chinese, in `site/src/reference/translations.ts`. Until then those pages show the English.
- **A new key**: add it to `src/lib/shortcuts.ts` and match it with `isShortcut()` rather than reading `event.key` by hand; say what it does in `shortcuts` of every catalogue. A key the macOS menu carries also needs its `menu` accelerator, which a test holds to `src-tauri/src/menu.rs`.

### What you write

Everything else is written by hand, in every language: what a feature is for, how to use it, what to look out for. When a pull request changes what users see, change the page that describes it in the same pull request, in English (`site/src/content/docs/docs/`), Russian (`site/src/content/docs/ru/docs/`) and Simplified Chinese (`site/src/content/docs/zh/docs/`, terms from `docs/i18n-glossary.md`). The words on the pages quote the interface: if you rename a button, search the docs for the old name.

### The Docs check

On every pull request the **Docs** job (`.github/workflows/docs.yml`) compares the app before and after it: texts added, removed or reworded in `src/locales/en.json`, Tauri commands, settings and their defaults and ranges, the `elti` command and its MCP tools, keyboard shortcuts, the actions offered with errors. If something changed and the pull request does not touch `site/`, it puts a warning in the job summary and a comment on the pull request that lists the changes and the pages that probably describe them. For example:

> ⚠️ This pull request changes what users see, but not the site (`site/`). Update the pages below, or label the pull request `docs-not-needed` if they need no change.
>
> **Pages that probably need a look**
> - settings — the tables of settings are made from the code and follow by themselves; check the words around them
>
> **Settings**
> - New setting `terminal.ligatures`, default `false`
>
> **The site is missing**
> - The setting `terminal.ligatures` has no words in `site/src/reference/settings.ts` (SETTING_DOCS): the site lists it by its name.

The job never fails. If the docs need no change (a fix that keeps the behaviour, a reworded error that the generated list already shows), label the pull request **`docs-not-needed`**; the comment then says it is settled. The same report locally:

```bash
pnpm --dir site docs-check --base origin/main
```

### Screenshots

The pictures of the app on the site are of the real interface: `site/screens/` renders `src/App.tsx` with the Tauri API stubbed and demo data in the vault, and shoots each scene in headless Chromium in every language.

```bash
pnpm --dir site screenshots              # every scene; CHROME=/path/to/chromium if it is not found
pnpm --dir site screenshots files keys   # some
```

A picture is replaced only when more than 0.5 % of its pixels changed (`--threshold`), so that another machine's anti-aliasing does not churn the files; `--force` replaces them all. The **Screenshots** workflow does the same every Monday and on demand (Actions › Screenshots › Run workflow) and opens a pull request when pictures changed. Changing what a scene shows, or adding one, is done in `site/screens/main.tsx` and `site/screens/shoot.mjs`.

The workflow uses `SCREENSHOTS_TOKEN` to push `site/screenshots` and open or update its pull request so the required CI checks start automatically. A maintainer can set it up in GitHub:

1. In **Settings › Developer settings › Personal access tokens › Fine-grained tokens**, [generate a fine-grained token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#creating-a-fine-grained-personal-access-token). Select `maxname` as the resource owner and grant access only to `elti`.
2. Set repository permissions **Contents** and **Pull requests** to **Read and write**.
3. In the repository's **Settings › Secrets and variables › Actions**, save the token as the repository secret `SCREENSHOTS_TOKEN`. Replace it before it expires.

With the secret missing, the workflow still captures screenshots and warns that it skipped publishing.

### Labels that fit

The same scenes, and more (sheets, questions, every Settings pane), are measured in every language at the window's default size: a label, button, column heading or date wider than its box fails the **Labels fit** job in CI.

```bash
pnpm fit                          # every screen, en, ru and zh-Hans
pnpm fit knownHosts --shots out   # one, with a picture of it in each language
LANGS=ru pnpm fit                 # one language
```

Make room for the words — a wider column for that language (`widths`), a line that wraps, a shorter form of a date — rather than shortening a translation. Text of the user's own that may end in an ellipsis (an address, a path, a command) is marked `data-clip` (`clip` on a table cell). A new screen or sheet gets a scene in `site/screens/main.tsx` and in `SCENES` in `site/screens/fit.mjs`.

### Deploying

Cloudflare Pages rebuilds elti.sh when `site/` changes on `main`. When only the sources of the generated parts change, the `Site deploy` job in CI asks for a build through a deploy hook (the `CF_PAGES_DEPLOY_HOOK` secret).

## Pull requests

The [template](.github/pull_request_template.md) asks what changed, how it was tested, and whether the site was updated or why it need not be.

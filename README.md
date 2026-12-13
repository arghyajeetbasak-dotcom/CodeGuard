# CodeGuard

**Automated AI code review as a modern website and installable Progressive Web App (PWA).**

Paste source code or drop a file, and CodeGuard pinpoints bugs, security risks, and edge cases, explains each finding in plain English, suggests drop-in fixes matched to your indentation, and builds a full before-and-after diff.

- **Website:** https://codeguard-zeta.vercel.app
- **Review App:** https://codeguard-zeta.vercel.app/app

---

## Features

- **Exact Line Targeting** — Every finding is clamped to real source lines in your file, with an **Inline review** view that places comments directly beneath the affected lines.
- **Severity Ranking & Filtering** — Issues are categorized as **Error**, **Warning**, or **Better way**, with one-click severity filters.
- **Drop-In Fixes & Patch Control** — Each issue includes replacement code. Untick any fix you disagree with and the corrected file updates immediately; overlapping edits are flagged instead of silently merged.
- **Unified & Split Diffs** — Inspect the complete before-and-after diff in Unified or side-by-side Split view, then copy, download, or load the corrected file back into the editor (with one-click Undo).
- **Multi-Language Support** — Supports JavaScript, TypeScript, Python, Java, C, C++, C#, Go, Rust, PHP, Ruby, Swift, Kotlin, SQL, HTML/CSS, and Bash, plus Auto-detect and built-in sample snippets.
- **Editor Ergonomics** — Line-number gutter, `Tab` / `Shift+Tab` indentation, word-wrap toggle, drag-and-drop file loading, character limit meter, and `Ctrl/Cmd + Enter` shortcut.
- **Shareable Markdown Reports** — Export any review as a clean `.md` report for pull requests or issue trackers.
- **Privacy-First & Installable PWA** — No server database or code logging; review history is stored only in your browser's `localStorage`. Installable as a standalone desktop or mobile app with offline shell support.

---

## Architecture

CodeGuard has zero runtime dependencies and no build step:

1. **Frontend (`public/`)** — Static HTML, modular CSS, vanilla JS, and a Service Worker (`sw.js`) for offline app-shell caching.
2. **Serverless API (`api/review.js`)** — A Vercel Function that accepts `POST /api/review`, numbers each source line, calls the Google Gemini API (`gemini-3.5-flash-lite` by default) with structured JSON output, clamps line ranges, and anchors `original` snippets to your exact source lines.
3. **Shared Core (`public/core.js`)** — Pure review normalization, fix-merging, LCS line-diffing, and Markdown export logic shared by the browser app, the serverless function, and the unit test suite.

---

## Environment Variables

Configure these in **Vercel → Project Settings → Environment Variables** (or in a local `.env` file):

| Name | Required | Default | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | **Yes** | — | Your Google AI Studio Gemini API key. Kept server-side only. |
| `CODEGUARD_ACCESS_CODE` | No | — | Optional access code required via the app prompt (`X-Access-Code` header) to protect your API quota. |
| `CODEGUARD_MODEL` | No | `gemini-3.5-flash-lite` | Gemini model ID used for code reviews. |
| `CODEGUARD_RATE_LIMIT` | No | `20` | Best-effort per-IP request limit per 10-minute window per serverless instance (`0` disables). |
| `CODEGUARD_MAX_CHARS` | No | `30000` | Maximum input size in characters per review. |

---

## Deploy to Vercel

### Option A: Vercel CLI

```bash
npm i -g vercel
vercel
vercel env add GEMINI_API_KEY
vercel env add CODEGUARD_ACCESS_CODE   # recommended for public deployments
vercel --prod
```

### Option B: GitHub Integration

1. Push this repository to GitHub.
2. In Vercel, select **Add New → Project** and import the repository with the default settings (`Framework Preset: Other`; `vercel.json` configures `outputDirectory`, `functions`, and security headers).
3. Add `GEMINI_API_KEY` (and optionally `CODEGUARD_ACCESS_CODE`) under **Settings → Environment Variables**, then redeploy.

---

## Local Development

Requires **Node.js >= 20**.

```bash
# Run with a mock reviewer (no API key needed; great for UI work)
npm run dev:mock

# Run with the live Gemini API (reads GEMINI_API_KEY from shell or .env)
npm run dev

# Run unit tests for core review logic and API handler
npm test
```

The local dev server runs at `http://localhost:3000` and mirrors Vercel's routing and Content-Security-Policy headers.

---

## Project Structure

```text
api/
  review.js              Vercel serverless function (GET config, POST review)
public/
  index.html             Marketing website with interactive demo & diff showcase
  app.html               Code review workspace (PWA)
  app.js                 Workspace state, editor controls, diff & history UI
  core.js                Shared pure review, fix-application, diff, and export logic
  site.js                Landing page interactive demo tabs and diff mode switcher
  common.js              Theme persistence (light/dark) and service worker registration
  base.css               Design tokens, typography, layout, and button styles
  components.css         Severity pills, issue cards, and diff table components
  site.css               Landing page styles
  app.css                Workspace and editor styles
  sw.js                  Service worker for offline app shell
  manifest.webmanifest   PWA manifest and app icons
scripts/
  dev.js                 Zero-dependency local dev server with optional mock mode
test/
  core.test.js           Unit tests for normalization, fix merging, and diffing
  api.test.js            Unit tests for the /api/review handler
vercel.json              Output directory, function timeout, and security headers
.env.example             Environment variable template
package.json             Project metadata and npm scripts
```

---

## Security & Limits

- **API Key Isolation:** `GEMINI_API_KEY` is read exclusively in `api/review.js` and never exposed to the browser.
- **Public Quota Protection:** Set `CODEGUARD_ACCESS_CODE` to gate reviews behind an access code, and configure spend/rate limits in Google AI Studio and Vercel Firewall.
- **Input Cap:** Inputs are capped at `30,000` characters per review (`CODEGUARD_MAX_CHARS`), with a `60` second serverless function timeout.
- **AI Disclaimer:** Reviews are generated by an AI model and may occasionally miss edge cases or suggest incorrect changes. Always inspect diffs and run your test suite before shipping.

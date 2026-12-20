# Draft GitHub issues

Review and edit these, then tell Claude to create them (it'll use `gh issue create` and create the labels).
Labels to create first: `good first issue`, `help wanted`, `enhancement`, `bug`, `triage`, `docs`, `tests`.

---

## 1. Let users choose the ZIP filename pattern from CSV columns
**Labels:** good first issue, enhancement

Right now the ZIP download names each PDF `certificate_<rowId>_<Name>.pdf` and only recognises a hardcoded list of name columns (`Name`, `Full Name`, `Recipient`, `Student Name`). If your CSV uses `Participant` or `Roll No`, you get `certificate_17.pdf`.

**Goal:** on the download step, let the user pick a pattern such as `{{Name}}_{{Event}}.pdf` using their CSV columns, with the current behaviour as the default.

**Where to look**
- `src/components/wizard/GenerationView.tsx` (around lines 191–218): where filenames are built today
- CSV headers are available from the session rows (`rows[].data`)

**Done when**
- A small input or select on the download panel sets the pattern
- Unsafe filename characters are stripped (keep the existing sanitising)
- Duplicate names get a suffix (`Aarav_Sharma.pdf`, `Aarav_Sharma_2.pdf`)

---

## 2. Warn about duplicate rows and invalid emails after CSV upload
**Labels:** good first issue, enhancement

Organisers often paste the same person twice or have typos like `john@gmail` in their sheet. Today we only find out when Gmail sending fails.

**Goal:** after upload, show a non-blocking warning: "3 duplicate rows · 2 invalid emails", with a way to see which rows.

**Where to look**
- `src/services/csvService.ts`: parsing
- `src/utils/recipientColumn.ts`: `isValidEmail` and email-column detection already exist, so reuse them
- `src/components/wizard/UploadCSV.tsx`: the preview table where the warning should appear

**Done when**
- Duplicates are detected on the email column (fall back to the full row if there's no email column)
- Invalid emails are listed with their row numbers
- Upload still succeeds; it's a warning, not an error

---

## 3. Support Excel (.xlsx) uploads
**Labels:** good first issue, enhancement

We have a "certificate generator from Excel" page, but the uploader only accepts `.csv`, so people have to export from Excel first. `exceljs` is already in `package.json`.

**Where to look**
- `src/components/wizard/UploadCSV.tsx` (`accept=".csv, text/csv"`)
- `src/services/csvService.ts`: return the same `ParsedCSV` shape so nothing downstream changes

**Done when**
- `.xlsx` files upload and preview exactly like CSVs (first sheet, first row = headers)
- The 400-row limit and header sanitising still apply
- Bonus: lazy-load `exceljs` so it doesn't grow the main bundle

---

## 4. Set up Jest and add the first unit tests for csvService
**Labels:** good first issue, tests

`jest`, `jest-environment-jsdom` and Testing Library are already in devDependencies, but there's no config and no tests yet.

**Done when**
- `jest.config.ts` works with the `@/` path alias and TypeScript
- `npm test` script added to `package.json`
- Tests for `sanitizeHeader` and `parseCSV`: empty file, missing headers, more than 400 rows, special characters in headers
- (Optional) GitHub Action that runs `npm run lint` and `npm test` on PRs

---

## 5. Add more Google fonts to the font picker
**Labels:** good first issue, enhancement

The font list in `src/core/engine/fontManager.ts` (`POPULAR_GOOGLE_FONTS`) covers a few Latin fonts plus Hindi and Arabic. Common certificate requests include Tamil, Bengali, Telugu, Japanese and Chinese, plus more formal or script Latin fonts.

**Done when**
- At least 5 new fonts are added with correct `.ttf` URLs and a `scriptSupport` value
- Each one is verified to render in a generated PDF (attach a screenshot to the PR)

---

## 6. Don't send analytics events from localhost
**Labels:** good first issue

`src/config/analytics.ts` falls back to the production GTM/GA4 IDs, so running `npm run dev` sends events to production analytics and pollutes the data.

**Done when**
- Analytics only loads when `NODE_ENV === 'production'` or an env var opts in
- Local dev and Vercel preview deploys send nothing by default

---

## 7. Dark mode
**Labels:** help wanted, enhancement

Respect `prefers-color-scheme` and add a toggle. The app uses Tailwind CSS 4 with tokens like `bg-background`, `text-foreground` and `border-border` in `src/app/globals.css`, so most of the work is defining dark values for those tokens and fixing the hardcoded `bg-white` usages.

**Done when**
- Landing page, `/tool`, `/email` and `/guide` look right in dark mode
- The certificate canvas itself stays white (it's the document being edited)

---

## 8. Clearer UX for Gmail daily send limits on large batches
**Labels:** help wanted, enhancement

Personal Gmail accounts can send roughly 500 emails a day (Workspace accounts more). With a 400-row batch it's easy to hit this halfway through, and the error today is generic.

**Where to look**
- `src/core/queue/emailQueue.ts` (already detects `quota exceeded`)
- `src/views/email/EmailView.tsx`

**Done when**
- Before sending, users with large batches see a note about daily limits
- When the quota is hit, the queue pauses with a clear message and remaining emails can be resumed tomorrow (the session already persists in IndexedDB)

---

## 9. Docker image for self-hosting
**Labels:** help wanted, enhancement, docs

Some schools and NGOs can't use a hosted tool for privacy reasons. A `Dockerfile` plus `docker-compose.yml` that runs Next.js and the Flask API together would make self-hosting a one-liner.

**Done when**
- `docker compose up` serves the app on `:3000` with `/api` proxied to Flask
- The README has a "Self-host with Docker" section
- Frontend-only mode works without any Google credentials

---

## 10. Stop committing Python `__pycache__` files
**Labels:** good first issue

`api/__pycache__/` and `tests/__pycache__/` are tracked in git and show up as modified after every local run.

**Done when**
- They're removed from the index (`git rm -r --cached`) and covered by `.gitignore`

# Revise

**A minimal, local-first one-pane Markdown editor that feels like LaTeX — with clean LaTeX export and zero cloud.**

- **Live Web App:** https://denizbuldum.org/revise/ (GitHub Pages)
- **macOS Desktop App:** Unsigned `.dmg` built automatically via GitHub Actions on every PR and commit.

---

## Features

- **Distraction-Free One-Pane Canvas** — Pure black (dark mode) or crisp white (light mode) edge-to-edge canvas with authentic **Latin Modern Roman** typography and LaTeX title bars on `# H1`. Almost zero visible chrome while writing; quiet floating controls appear on hover.
- **Fluid Live LaTeX-Markdown** — Write clean Markdown with `$inline$` and `$$display$$` math (rendered live via KaTeX with auto-numbered equations and live editing preview), auto-numbered sections (`1`, `1.1`, `A`), `::: theorem` / `::: definition` / `::: proof` (`□`) blocks, booktabs tables, drag-and-drop local figures, BibTeX citations (`[@key]`), cross-references (`[@eq:...]`, `[@thm:...]`, `[@sec:...]`), and `\macro` / citation / label autocomplete.
- **Clean Standard LaTeX Export & Preview** — Switch to Typeset Preview (`⌘⇧P`) or export (`⌘E`) to clean, self-contained LaTeX (`.tex` or `.zip` bundle with `main.tex`, `references.bib`, and `figures/*`), Portable Markdown (`.md`), or Print/Save to PDF.
- **Zero Cloud & 5-Layer Local Storage** — Built for private, unpublished work with zero analytics, zero remote font CDNs, and an OS-level outbound network guard in the Electron desktop shell:
  1. **IndexedDB** structured vault (documents, BibTeX, figures, auto & manual version snapshots)
  2. **Origin Private File System (OPFS)** sandboxed file mirror
  3. **Synchronous Crash-Recovery Mirror** (`localStorage` write-ahead buffer)
  4. **Direct Local Disk Folder Sync** (native Node `fs` on macOS Electron; File System Access API on Chromium)
  5. **Portable Vault `.zip` Backup & Restore**

---

## Development

```bash
npm install

# Web dev server
npm run dev

# Electron desktop app (against dev server)
npm run electron:dev

# Typecheck (Web + Electron) & tests
npm run typecheck
npm test

# Build production web bundle
npm run build

# Build unsigned macOS DMG (on macOS)
npm run dist:mac:arm64
```

### Opening the Unsigned macOS `.dmg`

Because Revise does not currently use an Apple Developer ID certificate:
1. Open the `.dmg` and drag **Revise.app** into `/Applications`.
2. Right-click **Revise.app** → **Open**, or run once in Terminal:
   ```bash
   xattr -cr /Applications/Revise.app
   ```

---

## License

MIT — see [LICENSE](./LICENSE).

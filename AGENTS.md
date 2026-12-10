# AGENTS.md

SurfeX / Gemini Electron desktop client.

## Verify
- Run `npm test` (`node --test scripts/verify-identity.test.mjs`).
- Launch locally with `npm start`; package with `npm run dist`.

## Repo invariants
- **Identity consistency:** Keep `IDENTITY_MAP.md` and `scripts/verify-identity.test.mjs` aligned when changing app names, icons, or branding.
- **UI & design:** Follow [DESIGN.md](DESIGN.md) for layout, header stability, color discipline, and motion.
- **Repo hygiene:** Never commit built binaries (`dist/*.exe`), `node_modules/`, or temporary QA dumps.
- **Hidden spawns:** Spawn any child process hidden (`windowsHide: true`).
- **Git & PRs:** Branch off `main` and open a PR instead of pushing directly to `main`.

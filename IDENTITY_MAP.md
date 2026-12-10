# Surfex Identity Rationale

Executable invariants live in `scripts/verify-identity.test.mjs` (`npm test`). Keep only these non-obvious constraints in mind:

- **Do not align `package.json:description` or `build.productName` with `Surfex`.** Both intentionally stay `Outlook` because Microsoft Family Safety reports those fields.
- **Do not rename `DATA_APP_NAME` (`gemini`), `gemini-data.json`, `passwords.enc`, `persist:gemini`, `gemini:`, or `window.gemini`.** They are persistence/API contracts; renaming them orphans user data.
- **Keep `RUNTIME_APP_NAME = 'Surfex'`** so this build does not collide with another Gemini Electron single-instance lock.
- **`dist/Surfex.exe` is generated** — edit `src/` and rebuild with `npm run dist`.

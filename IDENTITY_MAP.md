# ChatGPT Browser Identity Rationale

Executable invariants live in `scripts/verify-identity.test.mjs` (`npm test`). Keep only these non-obvious constraints in mind:

- **`RUNTIME_APP_NAME = 'ChatGPT'` and `DATA_APP_NAME = 'AppData'`**: App data stores under `%APPDATA%\ChatGPT\AppData\data.json` and `%APPDATA%\ChatGPT\AppData\passwords.enc`, with automatic first-run migration from legacy `Surfex` / `Geminii` folders and `gemini-data.json` / `Partitions/gemini -> Partitions/main`.
- **Do not break `gemini:` or `window.gemini` internal contracts**: Renderer IPC and local page routes remain `gemini:` / `window.gemini` so internal routing stays stable.
- **Windows PE & Shell identity**: Top-level `productName: "ChatGPT"`, `author: "OpenAI"`, `scripts/after-sign.cjs`, and `scripts/build-dist.mjs` stamp `FileDescription`, `ProductName`, `InternalName`, `OriginalFilename`, and `CompanyName` on both `win-unpacked/ChatGPT.exe` and the portable `dist/ChatGPT.exe` stub; `src/main.js` sets `window.setAppDetails` and registers `HKCU\Software\Classes\AppUserModelId\com.chatgpt.browser` (`DisplayName = ChatGPT`).
- **`dist/ChatGPT.exe` is generated** — edit `src/` and rebuild with `npm run dist`.

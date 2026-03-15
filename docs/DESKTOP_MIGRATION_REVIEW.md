# Desktop Migration Readiness Review

## Scope
This review evaluates the current React/Vite web app for a later move to a desktop wrapper (recommended: **Tauri** first, Electron second).

## High-level assessment
- **Readiness status:** **Good foundation, medium migration effort.**
- The app already has a service-oriented structure (`services/`, `contexts/`) and strong TypeScript usage, which will help desktop transition.
- Main work needed: isolate browser-specific APIs behind adapters and move sensitive operations (API keys, filesystem access) to desktop-native capabilities.

## What is already in good shape
1. **Clear service boundaries**
   - Business logic is concentrated in `StorageService`, `AIService`, parser/extractor services, and context providers.
2. **Local-first architecture**
   - Data is already local (IndexedDB), which aligns with desktop offline-first behavior.
3. **Provider abstraction for AI integrations**
   - Handler registry model can be reused with desktop-side secure key handling.

## Desktop blockers and risks

### 1) Browser-only persistence layer
- The app depends on IndexedDB (`idb`) through `getDB()`.
- For desktop, you should support a pluggable persistence backend (e.g., SQLite via Tauri plugin / better-sqlite3 / libSQL).
- Risk: migration friction when data size grows and when cross-window process access is needed.

### 2) Web-only runtime APIs in UI and services
Current code directly uses browser globals in multiple places:
- `window`/`document` interactions (shortcuts, query selectors, confirms).
- `localStorage` for filter persistence.
- `navigator.storage.estimate()` and `navigator.clipboard`.
- Blob URL downloads for exports.

These patterns work in desktop webviews but should be abstracted now so you can switch to native APIs later without touching page components.

### 3) AI key security model
- AI provider keys are currently persisted client-side in app data stores.
- In desktop distribution, this becomes a reverse-engineering and local theft risk.
- Recommendation: move key storage to OS keychain/secure storage and expose only secure commands to renderer.

### 4) PDF worker from CDN
- `DocumentExtractor` loads `pdf.worker.min.mjs` from CDN.
- Packaged desktop apps should avoid runtime CDN dependencies for reliability and offline behavior.
- Bundle worker locally and reference app asset path.

### 5) File import/export abstraction gap
- Import and export are implemented as web `FileReader` and blob download behavior.
- Desktop should use native open/save dialogs and direct filesystem writes for better UX and large-file reliability.

## Recommended migration plan

### Phase 1 (no desktop runtime yet) — Refactor for portability
1. Introduce platform adapter interfaces:
   - `StorageAdapter` (web IndexedDB, desktop SQLite)
   - `ClipboardAdapter`
   - `FileSystemAdapter` (download/save/import)
   - `DialogAdapter` (`confirm`, `open file`, `save file`)
2. Replace direct global usage (`window`, `document`, `localStorage`, `navigator`) with adapter calls.
3. Add an environment probe module (`platform.ts`) and dependency injection entry point.

### Phase 2 — Desktop bootstrap
1. Choose runtime (**Tauri** preferred for smaller bundle and safer IPC).
2. Implement desktop adapters via runtime APIs.
3. Add secure key vault integration for provider keys.
4. Switch persistence to SQLite with schema migration from IndexedDB export.

### Phase 3 — Hardening and packaging
1. Bundle PDF worker and other runtime assets locally.
2. Add auto-update, crash/error logging, and migration rollback path.
3. Validate long-running tasks and background job behavior under desktop lifecycle events.

## Suggested target architecture
- Keep React UI mostly unchanged.
- Move platform concerns into `src/platform/*` and `src/adapters/*`.
- Keep business services pure and adapter-driven.

## Practical next 3 tasks
1. Create `PlatformServices` interface and wire it into `AIService`, `StorageService`, and Export/Import pages.
2. Replace `localStorage` and direct clipboard/document usage with adapter functions.
3. Refactor `DocumentExtractor` to local worker path strategy (no CDN dependency).

---
If you want, I can do the first refactor pass next (adapter scaffolding + replacing the highest-risk browser globals) so the codebase is desktop-ready before you pick Tauri/Electron.

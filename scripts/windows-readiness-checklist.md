# Windows Launch Readiness Checklist (MCQsMind)

## Packaging
- [x] Electron desktop wrapper present (`electron/main.cjs`, `electron/preload.cjs`)
- [x] Windows packaging scripts present (`electron:pack:win`, `electron:dist:win`)
- [x] Installer targets configured (`nsis`, `portable`)
- [x] Single-instance lock enabled

## Stability
- [x] Crash/unhandled exception logging in desktop main process
- [x] External links opened via shell, not new renderer windows
- [x] Queue cancellation/failure lifecycle hardened
- [x] Full backup/restore available in app UI

## Manual QA before release (Windows)
- [ ] Fresh install -> app launches
- [ ] Upgrade install retains IndexedDB user data
- [ ] Export full backup and restore roundtrip works
- [ ] Queue cancel during long task updates status correctly
- [ ] Offline start works after first launch
- [ ] Portable build runs from non-admin folder

## Release artifacts
- NSIS installer `.exe`
- Portable `.exe`
- SHA256 checksums

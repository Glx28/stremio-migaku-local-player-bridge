# UX contract

## Pairing settings

- **Owner:** `extension/options.html` and `extension/options.js`; no shared UI framework exists in this repository.
- **Source of truth:** extension `chrome.storage.local` key `pairingToken`.
- **Input:** native password field; pasted 40–64 character base64url token. Do not reveal saved value on load.
- **Save:** explicit submit; show an accessible success or error message without clearing unsaved input on failure.
- **Remove:** explicit button; remove only this key, keep learning preferences intact.
- **Verification:** options behavior unit tests, static extension manifest checks, package build, keyboard/focus inspection.

## Stream handoff

- **Owner:** Stremio content script and service worker; host accepts only the configured extension Origin and pairing token.
- **Source of truth:** current Stremio player state at click time; stale stream fingerprints abort handoff.
- **Privacy:** stream URL and subtitle text are request memory only; no persistence or logging.
- **Verification:** focused host/extension tests plus manual Windows browser acceptance ledger in README.

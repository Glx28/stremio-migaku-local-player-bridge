# Design context

## Product and audience

Windows browser extension for people who select a stream in Stremio Web and study it in Migaku Local Player. Options has one job: pair the extension with the loopback host.

## Direction

- **Palette:** slate ink `#173248`, cool paper `#f2f6f8`, white card `#ffffff`, signal blue `#176b99`, local teal `#197a67`, rule `#d6e1e7`.
- **Type:** system sans for instructions; UI monospace for loopback address and token.
- **Layout:** compact instrument sheet. Pairing token field is the primary control; the browser → `127.0.0.1` → Migaku route is the only graphic.
- **Signature:** teal loopback node names the boundary where stream and subtitle data remain local.
- **Theme:** light and dark use the same semantic tokens; no motion needed for this one-step task.

## Interaction rules

- Token stays masked and is stored in extension-local storage only after explicit save.
- Save validates locally; status uses a live region and retains field geometry across idle, success, and error.
- Remove token is explicit and has no confirmation dialog.
- Native text input and buttons retain keyboard, paste, password-manager, zoom, and forced-colors behavior.
- Never put the token, stream URL, or subtitle text in page copy, errors, logs, or analytics.

# Stremio → Migaku Local Player Bridge

Windows companion for handing the selected Stremio Web stream and readable subtitle files to Migaku Local Player through the browser’s local Chrome DevTools Protocol (CDP) endpoint.

**Release status:** v1.0.5 is a prerelease. Windows existing-profile playback acceptance is pending; no browser/version/profile combination is currently claimed as supported.

This project is independent. It does not require the Stremio-Pi repository, a Stremio add-on, AIOStreams, Tailscale, a proxy service, or a private endpoint. Firefox and Safari are out of scope.

## What it does

- Reads the current Stremio Web selection and its available subtitle tracks.
- Sends the stream URL and up to two selected subtitle files to Migaku Local Player in the same browser profile.
- Offers Automatic, Manual, and Disabled handoff modes, plus target and translation language preferences.
- Keeps the host on `127.0.0.1:3210`; CDP uses `127.0.0.1:9222`.
- Requires a per-install pairing token and the locally configured companion and Migaku extension IDs.
- Does not log stream URLs or subtitle text. Handoff data stays in request memory and is not persisted.

Streams that require request headers are rejected. Subtitle access is granted by the user for exact origins. HLS, MKV, and codecs depend on the browser and Migaku playback path; Migaku’s file-format list alone does not establish compatibility.

## Install a release

1. Download and extract `Stremio-Migaku-Local-Player-Bridge-v1.0.5-win-x64.zip` to a stable folder. Keep it there while the unpacked extension is installed.
2. In the existing browser profile, open its extensions page, enable Developer mode, and load the ZIP’s `extension` folder as unpacked. Do not move the extracted folder afterward; if its extension ID changes, rerun pairing. Sign into Migaku in this same profile if needed.
3. Open the extensions page and note the companion ID. Note the Migaku extension ID from the same browser profile. Keep both IDs local; they are written only to the per-user host config.
4. If the browser is closed, run this in PowerShell:

   ```powershell
   .\setup.ps1 -Browser brave
   ```

   If the selected browser is already open with loopback CDP enabled, pass `-ReuseRunningBrowser`; setup verifies that the live endpoint belongs to the selected browser, user-data directory, and profile, then leaves the browser running. Otherwise, close every window of that browser before setup. Choose `chrome` or `edge` only for an existing profile you intend to use. For an already-existing custom user-data directory or nonstandard browser installation, pass `-UserDataDirectory`, `-ProfileDirectory`, or `-BrowserPath`. Setup checks those folders exist. It copies the host under `%LOCALAPPDATA%`, creates a Start Menu shortcut, and launches the same existing profile with loopback remote debugging when needed. It never copies or creates a browser profile.
5. Paste the one-time token printed by setup into the extension’s **Options** page and save. The token is stored in this browser’s extension storage. Do not share it.
6. Later, launch the browser with the **Stremio Migaku Local Player** Start Menu shortcut. Select a stream in Stremio Web. Approve the browser’s CDP prompt if shown; the host does not suppress it.

Setup requires an existing browser installation, existing user-data directory, and existing profile folder. It exits if those are missing. It never imports, copies, migrates, resets, or silently replaces sign-ins.

To update the host or change pairing, close the browser, run `%LOCALAPPDATA%\StremioMigakuLocalPlayerBridge\Stop-Host.ps1`, then run `setup.ps1` from the new release ZIP. Setup generates a new token; save it again in extension Options.

### Chrome 136 and later

Chrome 136+ ignores remote-debugging flags when using its default data directory. This helper detects that combination and stops with an explanation. It will not create another Chrome profile. Use a browser/version/profile combination that passes the existing-profile CDP check. [Chrome’s remote-debugging change](https://developer.chrome.com/blog/remote-debugging-port?hl=en).

The helper checks `/json/version` on loopback after launch. This is a setup check, not a compatibility claim for every release or profile. Current release acceptance matrix:

| Browser | Existing-profile CDP check | Claim |
| --- | --- | --- |
| Brave | Not run against this release package on Windows | None yet |
| Chrome | Chrome 136+ default data directory blocked by upstream behavior; other combinations not run | None yet |
| Edge | Not run against this release package on Windows | None yet |

Only browser, version, and existing-profile combinations that pass the release’s CDP check and the manual handoff flow should be listed as supported.

## Build and test from source

Requirements: Node.js 24+ for source tests and build; network access for the official Windows runtime download during release packaging.

```sh
npm test
npm run verify
npm run build
```

The build downloads the pinned official Node.js v24.22.3 Windows x64 ZIP, verifies its SHA-256 against the official `SHASUMS256.txt`, and packages `node.exe` with its license. The resulting ZIP is written to `dist/`. No npm dependencies are installed.

`npm run verify` checks the extension manifest, required notices, loopback permission, and known private endpoint/profile markers without downloading the Windows runtime.

## Verification status

- Source baseline: live-verified Stremio Web → Migaku Local Player flow from companion 0.3.18, with the 0.3.19 cue-count wording fix. The inherited test used an HTTP H.264/AAC MP4 with SRT sidecars; it verified playback, French timed rows, seeking, and return to Stremio.
- This standalone package’s tests and ZIP build: run by CI/release workflow before publication.
- Installing this release into a Windows existing profile and normal restart: pending.
- Baseline MP4/SRT/VTT through the packaged extension: pending release acceptance.
- MKV and HLS: not tested; no compatibility claim.
- Brave → Chrome → Edge existing-profile matrix: pending. See table above.

Record each manual Windows run here with browser name/version, profile type (default or existing custom), CDP check result, stream container/codec, subtitle format, and playback/cue/seek/return results. Do not include account names, profile paths, stream URLs, or subtitle text.

## Inspiration and notices

[M-Stream-Bridge](https://github.com/Zielzy/M-Stream-Bridge) informed the extract → install → run packaging structure. This project does not copy its proxy, subtitle-provider, or DevTools-snippet code. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the vendored license files.

## License

Project source: MIT. Third-party components retain their separate license terms; see `licenses/` and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

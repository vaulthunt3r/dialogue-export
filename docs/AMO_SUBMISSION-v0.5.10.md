# Dialogue Export 0.5.10 for Mozilla Add-ons

## Signed release

[Install the Mozilla-signed XPI](https://github.com/vaulthunt3r/dialogue-export/releases/download/v0.5.10/Dialogue-Export-v0.5.10-signed.xpi) for Firefox 142 or later. The file is 361,632 bytes. All 46 non-manifest runtime files match the upload byte for byte. The manifest has equivalent JSON and the XPI adds five Mozilla signature files. The detached PKCS#7 signature, signed manifest digest and all 49 entry digests were verified.

| File | SHA-256 |
| --- | --- |
| `Dialogue-Export-v0.5.10-signed.xpi` | `40c1d358d8444f83c76ca4a804b814341b5c0ec7f5688df5a2d55b280a7d4ce3` |
| `Dialogue-Export-v0.5.10.zip` (AMO upload) | `291ead2b9dda861f04fbe85c89bbc0e6ff21d670c4045872ba881e70187e37b7` |
| `Dialogue-Export-v0.5.10-AMO-source.zip` | `e1844e639a30405e1eab4c80769699ddc18556714260613e5374aaaecce8c802` |

The AMO source reproduces both unsigned archives byte for byte. The public source archive includes the final release documentation. The runtime is unchanged.

## Submission files

Use the existing add-on `dialogue-export@extension` and its current distribution channel. This build targets Firefox 142.0 or later.

- Upload `Dialogue-Export-v0.5.10-AMO.zip` as the extension.
- Attach `Dialogue-Export-v0.5.10-AMO-source.zip` as the matching source for review. The package includes a minified copy of markdown-it 15.0.3 and its upstream source map.

## Reproduce the upload

Extract the source archive and run the following commands from its root on Windows. The build environment uses PowerShell 7.7.0, Node.js 24.19.0 and npm 12.0.2.

```powershell
npm ci --ignore-scripts
node scripts/vendor-markdown.cjs
./scripts/package.ps1 -OutputDirectory ./release/rebuilt-0.5.10
```

Use an empty destination that does not yet exist. Compare `release/rebuilt-0.5.10/Dialogue-Export-v0.5.10.zip` with the AMO ZIP. The packaging script copies runtime files unchanged and fixes entry timestamps and order. Run `npm test` for the development checks.

The vendor script copies the published parser and its source map from `node_modules/markdown-it/dist/browser` and collects the licenses. The lockfile pins the dependencies. First-party JavaScript is shipped as readable source. Icons are already included.

## Notes for reviewers

This update improves HTML recovery for saved ChatGPT conversations. Missing elements are handled individually. The extension checks saved references and fallback Markdown, then verifies any mounted answer against the active conversation. It parses a restricted subset of static layout data without running the saved program.

With AI response images enabled, the extension can render an unresolved element as a local PNG. It matches the surrounding content within the same assistant message. The renderer uses an inert copy, selected computed styles and available image data. The export contains the raster result. It does not capture the tab, request new permissions or upload conversation data.

The in-page menu returns after export. Firefox saves single files and numbered HTML parts to the configured download folder or a relative subfolder selected before export. PDF continues to use the print dialog.

## Suggested release note

Improves ChatGPT HTML export for cards, galleries and unfinished replies. Recovers missing elements where possible, preserves the rest of the conversation and downloads images concurrently. Remembers an optional download subfolder and keeps the export menu ready for the next conversation.

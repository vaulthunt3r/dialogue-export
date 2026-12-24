# Dialogue Export 0.5.10 — resilient ChatGPT HTML export

December 24, 2026. **[Install the Mozilla-signed XPI](https://github.com/vaulthunt3r/dialogue-export/releases/download/v0.5.10/Dialogue-Export-v0.5.10-signed.xpi)** in Firefox 142 or later. Reload open ChatGPT tabs after updating.

## Changes

- One unreadable card, missing image or unsupported reference no longer stops ChatGPT HTML export. The file keeps later messages and links warnings to numbered messages across parts.
- Cards and galleries recover text, captions, links and images from the same saved reply. Repeated image IDs are matched within each gallery. Missing pictures keep their place.
- With **AI response images** enabled, unresolved elements can be saved as inline PNGs from a verified copy on the page. The extension renders only the matched element locally, without capturing the tab or scrolling the chat.
- Direct ChatGPT HTML export downloads up to four images concurrently and shares repeated requests. A retry can run while other images finish. The original order, retry count and timeouts are preserved.
- Earlier unfinished replies keep available content. Empty leftover generation records are checked against the page. Active replies are marked as snapshots.
- Save TXT, Markdown, HTML and JSON to Firefox downloads or choose a relative subfolder before export. The extension waits for Firefox to confirm saving. The menu returns with your settings and selection, ready for another export. **Show in folder** locates the file or last HTML part.

## Limits and privacy

Recovery requires matching saved data or a matching element still loaded in the same answer. Some styles, controls and remote backgrounds can be missing in a PNG. If recovery fails, the HTML keeps available content and marks the gap. Conversation identity, branch, cancellation and resource checks still apply. PDF uses the print dialog. Multi-chat ZIP exports remain text-only.

No new permissions or host access are required. Conversation code is never executed. Recovery happens locally.

## Verification

All **379 automated tests passed**. The AMO validator reported zero errors, warnings or notices. Local Firefox 162.0.2 checks used synthetic conversations and covered all five single-chat formats, an offscreen PNG, offline images, gallery repair and a delayed retry. These checks do not cover every live ChatGPT layout.

## Release files

- **`Dialogue-Export-v0.5.10-signed.xpi`** — Firefox installation.
- **`Dialogue-Export-v0.5.10.zip`** — unsigned runtime for inspection or temporary loading.
- **`Dialogue-Export-v0.5.10-source.zip`** — development source, tests and final documentation.
- **`Dialogue-Export-v0.5.10-AMO-source.zip`** — preserved signing source that reproduces the unsigned runtime byte for byte.
- **`Dialogue-Export-v0.5.10-release-kit.zip`** — the extension, source archives, documentation and checksums in one download.
- **`SHA256SUMS.txt`** — hashes for the individual assets and the release kit. The copy inside the kit covers its contents.

[All release files](https://github.com/vaulthunt3r/dialogue-export/releases/tag/v0.5.10) · [Signing record and checksums](https://github.com/vaulthunt3r/dialogue-export/blob/v0.5.10/docs/AMO_SUBMISSION-v0.5.10.md)

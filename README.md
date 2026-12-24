# <img src="icons/icon-48.png" width="32" height="32" alt=""> Dialogue Export

**Keep your ChatGPT conversations. In files you can use.**

**[Project website · Русский / English](https://vaulthunt3r.github.io/dialogue-export/)** — features, video tour and installation.

A Firefox extension for exporting a conversation to **TXT, Markdown, HTML, JSON or PDF**, and saving multiple ChatGPT conversations in a **ZIP archive**. Compact monochrome controls, readable output and local processing.

**[Install 0.5.10 — Mozilla-signed XPI](https://github.com/vaulthunt3r/dialogue-export/releases/download/v0.5.10/Dialogue-Export-v0.5.10-signed.xpi)** · [All release files](https://github.com/vaulthunt3r/dialogue-export/releases/tag/v0.5.10) · [What's new](docs/RELEASE-v0.5.10.md)

**New in 0.5.10** — ChatGPT HTML export keeps going when a card or image is unavailable. It can save a verified page element as a PNG, download images in parallel and remember a subfolder in Firefox downloads. No new permissions. [Release notes and validation](docs/RELEASE-v0.5.10.md) · [Signing record](docs/AMO_SUBMISSION-v0.5.10.md).

## See it in a minute

https://github.com/user-attachments/assets/e546dcfa-6d1d-44d6-9456-a7b1ca0c2a5e

**[Watch the 60-second tour](https://github.com/user-attachments/assets/e546dcfa-6d1d-44d6-9456-a7b1ca0c2a5e)** · [Watch with EN/RU subtitles](https://vaulthunt3r.github.io/dialogue-export/#demo) · [Download MP4](https://github.com/vaulthunt3r/dialogue-export/releases/download/v0.5.9/Dialogue-Export-trailer-EN.mp4)

English titles and original music, with English captions and Russian subtitles on the website. Refreshed November 28, 2026 with current menu screens and no version number. All conversations and report counts are fictional demonstrations.

## What you can save

| | Current conversation | Multiple ChatGPT conversations |
| --- | --- | --- |
| Formats | TXT, MD, HTML, JSON, PDF | ZIP containing TXT, MD, HTML or normalized JSON |
| Selection | All messages or selected messages | Choose chats, search, select across pages or select all found |
| Code and tables | Code blocks, indentation and structured HTML/PDF | Code and tables in supported text/HTML formats |
| Images | Supported images in HTML/PDF; separate user and AI switches | Text-only; image files are not included |
| Large exports | Numbered parts for large **direct ChatGPT HTML/PDF** exports | Numbered ZIP parts with indexes and a report |
| Status | Progress, elapsed time, Stop and optional notifications | Ready/saved/failed counts and per-chat error explanations |

### Faster reading for saved ChatGPT chats

Version 0.5.6 adds direct reading of saved ChatGPT conversation data using your existing session. Supported **All messages → TXT/MD/HTML/PDF** exports no longer need to scroll the page to collect messages. The reader checks the conversation identity and follows the current response branch.

Direct reading also covers single-chat JSON and available saved Working / Thinking records. Saved ChatGPT conversations never switch to automatic page scrolling. In HTML, unsupported elements are recovered where possible and remaining gaps are marked. Temporary chats, selected messages and Gemini retain their page readers. The internal ChatGPT API can change, so direct export is not guaranteed for every conversation.

During user testing, a conversation containing **over 35,000 Markdown lines** exported quickly and completely; TXT, HTML and PDF were also confirmed. This is a user-reported result, not a controlled speed benchmark or a guarantee for every chat.

### Images and printable documents

Choose whether to include user images and AI-response images. Images are exported without added technical captions. Downloaded raster bytes are not re-encoded, but an available image may be a preview: equivalence to ChatGPT's **Download** original is not guaranteed.

Supported ChatGPT thumbnail cards retain their layout, badges and links in HTML/PDF through rendered-page collection. This can avoid scrolling when every mounted message matches the complete current conversation branch. If an OpenAI preview needs image-host permission, use **Allow image access**, then retry the export. Interactive widgets and every page style are not reproduced exactly.

Version **0.5.8** builds supported static cards and SVG diagrams directly from saved data, including repeated rows, calculated labels and proportional bars, even when the content is not loaded on the page. Image components use explicit URLs or exact saved references, including nested `image_group` results. Direct OpenAI previews use the extension's existing background download permission, avoiding page CORS failures; an explicitly saved supported preview is preferred over its original third-party image URL. When the normalized image list contains such previews, permission is checked before image downloading begins. Missing access can be enabled from the export menu, then export restarted. Unsupported cards can still use an already loaded, verified page node; they never trigger a scan of a saved chat. Success and error notices disappear after five seconds; the last error and structural diagnostic remain accessible in the export menu. Missing citation metadata is labelled without dropping surrounding text. See [release notes and limits](docs/RELEASE-v0.5.8.md).

**Stop** offers **Save collected / Discard** for direct HTML/PDF. Complete messages already prepared can be saved as a clearly marked partial export. The unfinished message is excluded. The choice remains available in the export menu. Already downloaded files remain after discarding. This is not resumable after a page reload.

Temporary image failures get up to three attempts with a fresh download link each time ChatGPT supplies a file reference. Completed images are retained. **Stop** also cancels retry waits. If an image remains unavailable, ChatGPT HTML marks the gap and continues. Direct PDF can offer a partial save.

Large direct HTML/PDF exports can split into numbered parts. HTML parts download sequentially. PDF opens a print page; select **Save as PDF** and print each part separately. **Compact PDF pagination** removes message boxes in print so text can flow across pages with fewer large gaps. It does not change the on-screen HTML layout.

### ChatGPT HTML recovery in 0.5.10

For a saved ChatGPT conversation, choose **All messages → HTML**. The export can start before the page displays the messages. If a card cannot be reconstructed, the extension can still use a loaded answer whose ID, author and position match the saved branch. Page elements with conflicting IDs are excluded from matching. If a card has no verified match, HTML keeps the available saved content, marks unsupported elements or missing images, and continues with later messages. Selected messages and temporary ChatGPT chats also mark unavailable page images.

When you export from the menu on the page, progress and **Stop** temporarily replace the menu. Once the export finishes, the menu returns with the same format, file name and message selection. You can start another export immediately.

For TXT, Markdown, HTML and JSON, leave **Firefox downloads** blank to use the download folder configured in Firefox. To choose a subfolder before starting, enter a relative path such as `Chats/Work`. The menu remembers it locally. Clear it to return to the main folder. Firefox saves single files and all numbered HTML parts there without an extra prompt. The extension waits for Firefox to confirm completion. PDF still uses the print dialog. Choose **Show in folder** in the export menu to locate the file or the last saved part. The button is available until the next export or page reload.

HTML renders common icons locally. An unfamiliar icon can appear as a short text label. If a card uses an unsupported visual style, the export keeps its content and applies the supported styles. Image groups use the saved results for that message. A missing or ambiguous image is marked where it belongs.

For saved ChatGPT HTML, a gallery with `refs` uses explicit image IDs or a matching ordered set of references in that reply. When several galleries reuse an ID, the exporter checks the matching gallery first. A missing image leaves a gap in its own position. An exact search query can also identify an image in a saved result without reading the compiled layout. The exporter never runs a new image search. Unrecognized layout containers can retain nested text and captions. For missing card text and pictures, the exporter checks the same reply's saved Markdown and any verified copy already on the page. It can fill individual gaps while preserving working links, code and pictures. When the evidence conflicts, the HTML marks the missing content. Recovery is automatic and diagnostics remain local.

If a saved ChatGPT card, gallery image or visual reference still has a gap, HTML export can match the surrounding text and the element inside the same loaded answer. With **AI response images** enabled, the extension renders that element locally as an embedded PNG. It works outside the visible area while the element remains mounted. No tab capture or scrolling is needed. Interactive controls, animations, remote backgrounds and some page styles may be absent. If the element is missing, changes during capture or cannot be matched, the exporter keeps the available content or a notice and continues.

Direct HTML export can download up to four images at once, including previews and images in different messages. A slow image can retry while the others finish. Matching references share a download within the same part. The extension preserves message and image order, the existing timeouts and up to three attempts per image. The slowest image can still delay saving the file.

When ChatGPT still marks an answer as in progress or interrupted after a later user message, HTML keeps its saved content and links to the earlier snapshot in a separate note. A matching loaded answer can supply text or an embedded image when the saved answer is empty. A longer version can also supply missing text if it begins with all the saved plain text. The note stays visible because the extension cannot verify that the response is complete.

A blank response still marked `in_progress` after a later question can be a leftover from generation. HTML first checks for saved text, attachments and a matching reply already loaded on the page. It skips any remaining empty entry, keeps the answer, images and activity belonging to that question, and renumbers the messages. If only the question or its activity remains, the question is marked **No saved reply text**.

An active last reply is marked **In-progress snapshot**, even if hidden records follow it. Empty interrupted answers, failures, unrecognized statuses and unfinished Working or Thinking records still produce warnings. Export again after generation finishes to capture the rest.

For inline references, the exporter reads saved links, file names, entity labels and explicit alternative text. If a reference remains unknown, it can use a matching loaded answer that preserves the surrounding text. When no reliable replacement is available, the HTML keeps the surrounding text and marks the gap.

When an answer repeats a marker, HTML uses the saved offsets or the order of its matching records if no offsets are given and the counts agree. Literal examples in code do not consume records. For a single-part marker with an explicit alternative and its own URL list, the exporter can preserve a caption or valid HTTP(S) links without fetching those destinations. It treats an empty record with no other payload inside prose as a separator. Ambiguous matches and unrecognized payloads still use the recovery path.

ChatGPT HTML numbers messages in export order. The warning summary links to each affected message in the file. A multiplier such as **#153 ×2** indicates two warnings in one message. Numbering continues across parts. **Copy diagnostic** includes a limited sample of positions, codes and reference categories. It omits conversation text, URLs and reference IDs. If Firefox denies image access, **Allow image access** and retry to include available previews.

Export still stops if the saved conversation cannot be read or verified, if the page changes during export, or if a document exceeds a hard resource limit. **Stop** still offers to save completed messages. PDF and history ZIP keep their existing handling of unsupported content.

### How single-chat export works

For a saved ChatGPT chat, **All messages** reads its saved data with your existing session and follows the current branch. The extension normalizes messages, renders ordinary Markdown and supported static cards/SVG locally, then prepares enabled images. It checks known OpenAI preview permission early, resolves file links, validates downloads and retries temporary failures without discarding the completed prefix.

Large HTML/PDF exports stage numbered parts locally to limit memory. HTML downloads the parts sequentially. PDF opens a print view. If the saved conversation or its branch cannot be verified, the extension stops and explains the problem. [HTML recovery and limits](docs/RELEASE-v0.5.10.md).

### Several chats, one ZIP workflow

Choose **ZIP** to open the local archive tab, then **Load list**. Search active or archived conversations, select the ones you need, choose the format inside the ZIP and export. Each ZIP part includes an index and manifest; the final report lists saved, failed and unattempted chats.

Unsupported chats are skipped while the others continue. If a later read error stops the queue, already prepared chats are saved when downloading remains available. **Stop** cancels unsaved work; completed downloads remain.

## Install and start

1. Download the signed XPI from the [latest release](https://github.com/vaulthunt3r/dialogue-export/releases/latest), open it in **Firefox 142 or later** and confirm installation.
2. Open or reload a ChatGPT conversation. Click the dialogue icon in the page margin or on the Firefox toolbar.
3. Choose your messages and format, review **Export options**, then press **Export** or **Prepare PDF**. Keep the source tab open until collection finishes.

**Page icon missing?** Firefox may allow the extension to run only after a toolbar click. Use **Show icon automatically** in the toolbar popup, or grant persistent access to ChatGPT through Firefox's extension menu, then reload the page.

Optional completion notifications are off by default. Enable them if you want a notification while reading another tab. A ready PDF layout still needs to be saved through Firefox's print dialog.

## Current limits

- **ZIP is a text archive, not a complete account backup.** It excludes image files, PDF, Working / Thinking sections and alternative branches. Project-chat coverage is unverified; JSON is the normalized exported message model. There is no automatic resume.
- **Some chat content is still unsupported.** A real 42-chat archive run saved 36 and rejected six: four `RICH_REFERENCE`, one `MESSAGE_TYPE` and one `RESPONSE_UNFINISHED`. These cases remain open. The report explains failures; try exporting an affected chat separately from its page.
- **Very large or image-heavy chats still have limits.** Numbered parts reduce retained output, but response, image and message limits remain. They do not cap Firefox's total RAM. One image-bearing chat was confirmed in three HTML/PDF parts; coverage of every heavy chat is not established.
- **Activity export includes only available content.** Saved-chat export reads available Thinking summaries and Working updates directly; it does not reconstruct missing tool-event details. Selected-message and temporary-chat exports still need expanded sections. Interactive applications and arbitrary component programs are not supported by the static renderer.

Check the beginning, middle and end of important exports. [Report a problem](https://github.com/vaulthunt3r/dialogue-export/issues) with the extension/browser version and error code; private conversation text is usually unnecessary. Archive reports contain chat titles and IDs, so review them before sharing.

**Coming next:** more supported message variants, ZIP with separate original image files where available, and broader large-chat testing. See the [wishlist](docs/WISHLIST.md).

## Compatibility and privacy

ChatGPT is the focus of the direct-reading and ZIP features. **Google Gemini remains supported for current-conversation exports through page collection**; it does not have the ChatGPT direct reader or history ZIP workflow.

Processing takes place in Firefox. There are no developer uploads, analytics or telemetry. Direct export makes authenticated requests to ChatGPT after your action; it is not an offline retrieval method. Temporary multipart storage, image requests and permissions are explained in the [privacy policy](PRIVACY.md).

**Upgrading from 0.5.2?** That version could mix messages from another conversation. Review important old exports and re-export affected files with the current version. [Details of the 0.5.3 fix](docs/RELEASE-v0.5.3.md).

## Development and acknowledgments

For the 0.5.10 signing build, follow the [reproduction and packaging instructions](docs/AMO_SUBMISSION-v0.5.10.md). From the source archive, run `npm ci --ignore-scripts` and `npm test` for the development checks. For a temporary Firefox installation, extract the runtime ZIP and load its `manifest.json` through `about:debugging#/runtime/this-firefox`.

The direct-reading approach was inspired by **[John2022 / ChatGPT Conversation Export](https://github.com/John2022/chatgpt-conversation-export)**. Thank you for demonstrating the benefit of retrieving conversation data directly. Dialogue Export combines direct reading with its existing page collector, validation, output formats and archive workflow. [markdown-it](https://github.com/markdown-it/markdown-it) handles Markdown rendering locally; dependency and icon notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

[MIT License](LICENSE) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Trailer sources](promo/tour/README.md)

Created by **vaulthunt3r**. Independent project; not affiliated with or endorsed by OpenAI or Google.

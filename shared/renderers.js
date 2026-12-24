(function (root) {
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const role = (value, provider) => value === 'user' ? 'User' : (provider || 'Assistant');
  const date = iso => new Date(iso).toLocaleString('en-US');
  function activityText(message, options, markdown = false) {
    if (!options.includeActivity) return '';
    return (message.activities || []).map(a => `${markdown ? '### ' : ''}${a.title}\n\n${a.expanded ? (markdown ? a.markdown : a.text) : '[Section was collapsed; its contents were not collected.]'}\n\n`).join('');
  }
  function activityHtml(message, options) {
    if (!options.includeActivity) return '';
    return (message.activities || []).map(a => `<details class="export-activity" open><summary>${esc(a.title)}</summary>${a.expanded ? a.html : '<p>Section was collapsed; its contents were not collected.</p>'}</details>`).join('');
  }

  function warningLabel(warnings) {
    if (!warnings) return '';
    const label = warnings.RESPONSE_IN_PROGRESS ? 'In-progress snapshot'
      : warnings.RESPONSE_UNFINISHED ? 'Message may be incomplete'
      : warnings.ACTIVITY_UNFINISHED ? 'Activity may be incomplete' : 'Some content unavailable';
    return ` <small class="export-unavailable">${label}</small>`;
  }

  function timestamp(message, options) {
    return options.includeTimestamps ? root.ChatArchiveTimestamps.display(message.createdAt) : '';
  }

  function timestampWarning(data, options) {
    if (!options.includeTimestamps) return '';
    const summary = root.ChatArchiveTimestamps.summarize(data.messages);
    return summary.available < summary.total ? root.ChatArchiveTimestamps.notice(summary) : '';
  }

  function header(data, options, markdown = false) {
    if (!options.includeTitle) return '';
    return markdown
      ? `# ${data.title}\n\nSaved: ${date(data.exportedAt)}\n\nSource: ${data.url}\n\n---\n\n`
      : `${data.title}\nSaved: ${date(data.exportedAt)}\nSource: ${data.url}\n\n`;
  }
  function partialNotice(data) {
    const partial = data.partialExport;
    return partial ? `Partial export — ${partial.reason === 'image-error' ? 'interrupted by an image error' : 'stopped by user'}. ${partial.messages} of ${partial.totalMessages} complete messages included. The unfinished message and later messages are not included.` : '';
  }

  const api = {
    txt(data, options = {}) {
      const warning = timestampWarning(data, options);
      return (partialNotice(data) ? `${partialNotice(data)}\n\n` : '') + header(data, options) + (warning ? `${warning}\n\n` : '') + data.messages.map(m => {
        const time = timestamp(m, options);
        return `${role(m.role, data.provider)}:${time ? `\n${time}` : ''}\n${activityText(m, options)}${m.text}`;
      }).join('\n\n' + '─'.repeat(48) + '\n\n') + '\n';
    },
    md(data, options = {}) {
      const warning = timestampWarning(data, options);
      return (partialNotice(data) ? `> ${partialNotice(data)}\n\n` : '') + header(data, options, true) + (warning ? `*${warning}*\n\n` : '') + data.messages.map(m => {
        const time = timestamp(m, options);
        return `## ${role(m.role, data.provider)}\n\n${time ? `*${time}*\n\n` : ''}${activityText(m, options, true)}${m.markdown || m.text}`;
      }).join('\n\n---\n\n') + '\n';
    },
    json(data, options = {}) {
      const output = { ...data, messages: data.messages.map(message => {
        const item = { ...message };
        if (!options.includeActivity) delete item.activities;
        if (options.includeTimestamps) item.createdAt = root.ChatArchiveTimestamps.normalize(item.createdAt);
        else { delete item.createdAt; delete item.messageId; }
        return item;
      }) };
      if (options.includeTimestamps) output.messageTimestamps = root.ChatArchiveTimestamps.summarize(output.messages);
      else delete output.messageTimestamps;
      return JSON.stringify(output, null, 2);
    },
    html(data, options = {}, printPage = false) {
      const part = data.exportPart;
      const partialNote = partialNotice(data) ? `<p class="export-partial-note" style="border:2px solid #596273;padding:12px"><strong>${esc(partialNotice(data))}</strong></p>` : '';
      const partNote = part ? `<p class="export-part-note"><strong>Part ${esc(part.index)} of ${esc(part.total)}</strong> · Messages ${esc(part.first)}–${esc(part.last)} of ${esc(part.messages)}</p>` : '';
      const meta = options.includeTitle || part ? `<header>${options.includeTitle ? `<h1>${esc(data.title)}</h1><p>Saved: ${esc(date(data.exportedAt))}</p><p><a href="${esc(data.url)}">${esc(data.url)}</a></p>` : ''}${partNote}</header>` : '';
      const warning = timestampWarning(data, options);
      const timestampNote = warning ? `<p class="timestamp-note">${esc(warning)}</p>` : '';
      const numbered = data.provider === 'ChatGPT' && !printPage && options.outputFormat !== 'pdf';
      const first = Number.isSafeInteger(part?.first) && part.first > 0 ? part.first : 1;
      const affected = [], snapshots = [];
      const messages = data.messages.map((m, index) => {
        const number = first + index;
        const target = numbered ? ` id="message-${number}"` : '';
        const position = numbered ? ` <span class="export-number">#${number}</span>` : '';
        const time = timestamp(m, options);
        const timeElement = time ? `<time class="message-time" datetime="${esc(root.ChatArchiveTimestamps.normalize(m.createdAt))}">${esc(time)}</time>` : '';
        if (m.htmlWarnings) {
          const count = Object.values(m.htmlWarnings).reduce((sum, n) => sum + n, 0);
          affected.push(`<a href="#message-${number}">#${number}${count > 1 ? ` ×${esc(count)}` : ''}</a>`);
        }
        let sourceNote = '';
        if (numbered && m.noSavedReplyText) {
          sourceNote = ' <small class="export-source-state">No saved reply text</small>';
        } else if (numbered && m.responseNote) {
          snapshots.push(`<a href="#message-${number}">#${number}</a>`);
          const state = m.responseNote === 'partial' ? 'Interrupted response' : 'Earlier snapshot';
          sourceNote = ` <small class="export-source-state">${state}${m.responseExtended ? ' · additional content from the page' : ''} · may be incomplete</small>`;
        }
        const back = numbered && m.htmlWarnings ? ' <a class="export-back" href="#export-warnings">↑ Warnings</a>' : '';
        return `<article class="${m.role}"${target}><h2>${role(m.role, data.provider)}${position}${sourceNote}${warningLabel(m.htmlWarnings)}${back}</h2>${timeElement}<div class="message">${activityHtml(m, options)}${m.html}</div></article>`;
      }).join('');
      const links = numbered ? `<nav aria-label="Messages with warnings">${affected.join(' ')}</nav>` : ' The affected messages are marked below.';
      const warningNote = affected.length ? `<aside class="export-warning" id="export-warnings" role="note">Some content was unavailable in ${affected.length} ${affected.length === 1 ? 'message' : 'messages'}${part ? ' in this part' : ''}.${links}</aside>` : '';
      const snapshotNote = snapshots.length ? `<aside class="export-source-note" role="note">ChatGPT marked ${snapshots.length === 1 ? 'an earlier response' : 'earlier responses'} as unfinished. The available content is included. ${snapshots.join(' ')}</aside>` : '';
      const printToolbar = printPage ? `<aside class="print-toolbar"><div><strong>Your PDF layout is ready</strong><span>Click the button, then choose “Save to PDF” in Firefox.</span></div><button type="button" onclick="window.print()">Save as PDF</button></aside>` : '';
      return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(data.title)}</title><style>
      :root{color-scheme:light;font:16px/1.6 system-ui,sans-serif}body{max-width:900px;margin:40px auto;padding:0 24px;background:#fff;color:#1d2026}.print-toolbar{position:sticky;top:12px;z-index:10;display:flex;align-items:center;justify-content:space-between;gap:20px;margin:0 0 28px;padding:14px 16px;border:1px solid #cfd6e5;border-radius:10px;background:#f4f7ff;box-shadow:0 8px 30px #2432521f}.print-toolbar div{display:grid}.print-toolbar span{font-size:13px;color:#596273}.print-toolbar button{flex:none;border:0;border-radius:7px;padding:10px 15px;background:#15994a;color:#fff;font:600 14px system-ui;cursor:pointer}.print-toolbar button:hover{background:#1eb85c}header{border-bottom:1px solid #d8dce4;margin-bottom:30px}h1{font-size:28px}article{padding:20px 22px;margin:0 0 16px;border:1px solid #dfe3ea;border-radius:12px;break-inside:avoid}article.user{background:#f4f7ff}h2{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:#596273;margin:0 0 10px}.message>:first-child{margin-top:0}.message>:last-child{margin-bottom:0}.chat-archive-text-block,.chat-archive-embedded-block{margin:14px 0;padding:14px;border:1px solid #cfd6e5;border-radius:8px;background:#f8f9fc}pre{overflow:auto;padding:14px;background:#17191e;color:#f2f3f5;border-radius:8px;white-space:pre-wrap}code{font-family:ui-monospace,monospace}table{border-collapse:collapse;width:100%}th,td{border:1px solid #cfd4dc;padding:7px;text-align:left}img{max-width:100%;height:auto}@media print{body{margin:0;max-width:none}.print-toolbar{display:none}article{border-color:#bbb;box-shadow:none}a{color:inherit;text-decoration:none}}
      .export-warning{padding:12px 16px;margin:16px 0;border:1px solid #b89960;border-radius:8px;color:#67420c;background:#fff8e9}.export-unavailable{font:500 .9rem/1.5 system-ui,sans-serif;color:#805300;background:#fff3d4;padding:.1em .35em;border-radius:4px}
      .export-source-note{font-size:14px;color:#435164;background:#f2f5f9;border-left:3px solid #8191ab;padding:10px 14px;margin:16px 0;overflow-wrap:anywhere}.export-source-note a{color:#234b81;font-variant-numeric:tabular-nums;margin-left:.35em}.export-source-state{color:#435164;letter-spacing:normal;text-transform:none;font-size:13px;font-weight:500;margin-left:.4em}
      .export-number,.export-warning a{font-variant-numeric:tabular-nums;letter-spacing:normal}.export-number{margin-left:.25em}.export-warning nav{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.export-warning a,.export-back{color:#67420c;text-underline-offset:3px}.export-warning a{padding:2px 8px;border:1px solid #d8b879;border-radius:5px;background:#fff;font-size:14px}.export-back{margin-left:.5em;text-transform:none;letter-spacing:normal;font-weight:500;white-space:nowrap}
      @media screen{main>article[id],.export-warning{scroll-margin-top:16px}main>article:target,.export-warning:target{outline:3px solid #ad7117;outline-offset:2px}.export-warning a:hover,.export-warning a:focus-visible{background:#ffe6ad}}
      @media print{.export-back{display:none}}
      .chat-archive-component{print-color-adjust:exact;-webkit-print-color-adjust:exact}
      .export-static-component>p{margin:0}.export-static-component>p+p{margin-top:.5em}.export-static-component[data-d-component="row"]>*{min-width:0}.export-unavailable-reference{color:#596273;font-size:.85em}
      .message th>:first-child,.message td>:first-child{margin-top:0}.message th>:last-child,.message td>:last-child{margin-bottom:0}
      .message-time{display:block;font-size:12px;line-height:1.5;color:#596273;margin:-4px 0 14px}.timestamp-note{font-size:13px;color:#596273;border-left:3px solid #a8adb5;padding:8px 12px;margin:0 0 20px}
      .export-api-figure{margin:14px 0;break-inside:avoid}.export-api-figure .export-api-image{margin-bottom:6px}
      .chat-archive-card{display:grid;grid-template-columns:minmax(0,var(--export-card-width,136px)) minmax(0,1fr);align-items:start;gap:12px;max-width:100%;height:auto;overflow:visible}.chat-archive-card-image-right{grid-template-columns:minmax(0,1fr) minmax(0,var(--export-card-width,136px))}.chat-archive-card>*{min-width:0}.chat-archive-card figure{margin:0;min-width:0}.chat-archive-card img{display:block;width:100%;max-width:100%;height:auto;border-radius:var(--export-card-radius,0);aspect-ratio:var(--export-card-ratio,auto);object-fit:var(--export-card-fit,cover)}@media screen and (max-width:600px){.chat-archive-card,.chat-archive-card-image-right{grid-template-columns:minmax(0,1fr)}.chat-archive-card figure{max-width:var(--export-card-width,136px)}}
      .message{min-width:0;overflow-wrap:anywhere}.message h1,.message h2,.message h3,.message h4{color:inherit;text-transform:none;letter-spacing:normal;line-height:1.3;margin:1em 0 .5em}.message h1{font-size:26px}.message h2{font-size:22px}.message h3{font-size:19px}.message h4{font-size:17px}.message table{table-layout:fixed}.message blockquote{border-left:3px solid #cfd4dc;margin:1em 0;padding-left:16px;color:#596273}.export-api-image{display:block;max-width:100%;height:auto;margin:14px 0}@media print{.export-api-image{max-height:9in;width:auto;object-fit:contain}.message thead{display:table-header-group}.message th,.message td{overflow-wrap:anywhere}.chat-archive-code-short{break-inside:avoid}.message h1,.message h2,.message h3,.message h4{break-after:avoid}}
      .chat-archive-code{margin:16px 0;border:1px solid #cfd4dc;border-radius:8px;background:#17191e;color:#f2f3f5}.chat-archive-code-label{padding:8px 14px;border-bottom:1px solid #596273;font:600 12px system-ui,sans-serif}.chat-archive-code pre{margin:0;border-radius:0 0 8px 8px;font-size:13px;line-height:1.5;tab-size:4;overflow-wrap:anywhere}.export-code-keyword{color:#c4a7ff}.export-code-string{color:#a6df9a}.export-code-literal{color:#ffca85}.export-code-comment{color:#a4aebc}@media print{.chat-archive-code,.chat-archive-code pre{color:#1d2026;background:#f6f8fa}.chat-archive-code .export-code-keyword{color:#6b21a8}.chat-archive-code .export-code-string{color:#166534}.chat-archive-code .export-code-literal{color:#9a3412}.chat-archive-code .export-code-comment{color:#4b5563}}
      ${options.compactPagination === true ? '@media print{article{display:contents;break-inside:auto}.message{margin-bottom:20px}article>h2{break-after:avoid}.message p{orphans:3;widows:3}.message pre,.message img,.message tr{break-inside:avoid}.chat-archive-code-label{break-after:avoid}.chat-archive-code pre{break-inside:auto;overflow:visible;orphans:3;widows:3}}' : ''}
      </style></head><body>${printToolbar}${partialNote}${meta}${warningNote}${snapshotNote}${timestampNote}<main>${messages}</main></body></html>`;
    }
  };
  root.ChatArchiveRenderers = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);

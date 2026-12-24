const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require('jsdom');
const FakeTimers = require('@sinonjs/fake-timers');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const ID = '12345678-1234-1234-1234-123456789abc', URL = `https://chatgpt.com/c/${ID}`;
const card = read('tests/fixtures/static-card.txt');
const textMessage = (id, role, text, more = {}) => ({ id, author: { role }, status: 'finished_successfully', create_time: 1700000000,
  content: { content_type: 'text', parts: [text] }, ...more });
function conversation() {
  const result = { conversation_id: ID, title: 'Direct fixture', current_node: 'root', mapping: { root: { id: 'root', parent: null, message: null } } };
  const append = message => { result.mapping[message.id] = { id: message.id, parent: result.current_node, message }; result.current_node = message.id; };
  for (let i = 0; i < 40; i++) {
    if (i === 1) {
      append(textMessage('thoughts', 'assistant', '', { channel: 'analysis', content: { content_type: 'thoughts', thoughts: [{ summary: 'Comparing plans', content: 'Checking **rates**.\n\n```js\nif (rate) {\n    compare();\n}\n```' }] } }));
      append(textMessage('working', 'assistant', 'Reviewing [source](https://example.com)', { channel: 'commentary' }));
      append(textMessage('hidden', 'assistant', 'HIDDEN RECORD', { channel: 'commentary', metadata: { is_visually_hidden_from_conversation: true } }));
      append(textMessage('raw-analysis', 'assistant', 'RAW ANALYSIS', { channel: 'analysis' }));
      append(textMessage('recap', 'assistant', '', { content: { content_type: 'reasoning_recap', content: 'SERVICE RECAP' } }));
      append(textMessage('tool', 'tool', 'RAW TOOL OUTPUT', { channel: 'commentary' }));
    }
    append(textMessage(`m${i}`, i % 2 ? 'assistant' : 'user', i === 1 ? card : `Message ${i}`));
  }
  result.mapping.old = { id: 'old', parent: 'm0', message: textMessage('old', 'assistant', 'OLD ALTERNATIVE') };
  return result;
}
function fixture(raw) {
  const d = new JSDOM('<main><div data-chatgpt-selection-message-id="m39"><p>Message 39</p></div></main>', { url: URL, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = d.window, clock = FakeTimers.withGlobal(w).install({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }), sent = [], requests = [];
  w.TextDecoder = TextDecoder; w.matchMedia = () => ({ matches: false });
  w.browser = { runtime: { onMessage: { addListener(fn) { w.receive = fn; } }, sendMessage: async request => { sent.push(request); return { ok: true }; } } };
  let scrollWrites = 0;
  for (const host of [w.document.documentElement, w.document.body, w.document.querySelector('main')]) {
    host.style.overflowY = 'auto';
    Object.defineProperties(host, { clientHeight: { value: 600 }, scrollHeight: { value: 50000 }, scrollTop: { get: () => 49400, set: () => { scrollWrites++; } } });
  }
  w.scrollTo = () => { scrollWrites++; };
  w.fetch = async (url, init) => { requests.push({ url, init }); return new Response(JSON.stringify(url.endsWith('/session') ? { accessToken: 'PRIVATE_TOKEN' } : raw), { headers: { 'content-type': 'application/json' } }); };
  for (const file of JSON.parse(read('manifest.json')).content_scripts[0].js.filter(file => !['content/panel.js', 'content/history.js'].includes(file))) w.eval(read(file));
  w.eval(read('shared/renderers.js'));
  return { w, clock, requests, sent, get scrollWrites() { return scrollWrites; }, async collect(options) {
    const pending = w.receive({ type: 'COLLECT', options });
    const settled = pending.then(value => ({ value }), error => ({ error })); await clock.runAllAsync(); return settled;
  }, close() { w.dispatchEvent(new w.Event('pagehide')); clock.uninstall(); w.close(); } };
}

test('all five formats collect forty messages and saved activity with only the final answer mounted and zero scrolling', async () => {
  for (const outputFormat of ['txt', 'md', 'json', 'html', 'pdf']) {
    const f = fixture(conversation()); try {
      const { value: data, error } = await f.collect({ outputFormat, includeActivity: true, includeTimestamps: true });
      assert.ifError(error); assert.equal(data.messages.length, 40); assert.equal(data.collectionMethod, 'chatgpt-api');
      assert.deepEqual(Array.from(data.messages, m => m.id), Array.from({ length: 40 }, (_, i) => `m${i}`));
      assert.equal(data.messages[1].activities.length, 2); assert.equal(data.messages[3].activities, undefined);
      assert.equal(data.messages[1].activities[0].title, 'Comparing plans'); assert.match(data.messages[1].activities[1].text, /Reviewing source/);
      assert.ok(data.messages.every(m => m.createdAt));
      const format = outputFormat === 'pdf' ? 'html' : outputFormat;
      const output = f.w.ChatArchiveRenderers[format](data, { includeActivity: true, includeTimestamps: true });
      assert.match(output, /Message 0/); assert.match(output, /Message 20/); assert.match(output, /Message 39/);
      assert.match(output, /Comparing plans/);
      assert.doesNotMatch(output, /PRIVATE_TOKEN|HIDDEN RECORD|RAW ANALYSIS|SERVICE RECAP|RAW TOOL OUTPUT|OLD ALTERNATIVE/);
      if (['html', 'pdf', 'json'].includes(outputFormat)) { assert.equal(data.componentMessages, 1); assert.match(data.messages[1].html, /width:10%/); assert.doesNotMatch(data.messages[1].html, /\{#each|&lt;card/); }
      if (outputFormat === 'json') { assert.match(data.messages[1].markdown, /<card/); assert.equal(typeof data.messages[1].text, 'string'); }
      assert.equal(f.scrollWrites, 0); assert.equal(f.requests.length, 2); assert.equal(f.clock.countTimers(), 0);
    } finally { f.close(); }
  }
});

test('activity off excludes summaries; consecutive turns and standalone activity retain correct ownership', async () => {
  const raw = conversation();
  raw.mapping.nextThought = { id: 'nextThought', parent: 'm2', message: textMessage('nextThought', 'assistant', '', { channel: 'analysis', content: { content_type: 'thoughts', thoughts: [{ summary: 'Second turn', content: 'Second activity' }] } }) };
  raw.mapping.m3.parent = 'nextThought';
  raw.mapping.last = { id: 'last', parent: raw.current_node, message: textMessage('last', 'assistant', 'Final update', { channel: 'commentary' }) };
  raw.current_node = 'last';
  const f = fixture(raw); try {
    const on = (await f.collect({ outputFormat: 'html', includeActivity: true })).value;
    assert.equal(on.messages[1].activities[0].title, 'Comparing plans');
    assert.equal(on.messages[3].activities[0].title, 'Second turn');
    assert.equal(on.messages[39].activities[0].text, 'Final update');
    const off = (await f.collect({ outputFormat: 'html', includeActivity: false })).value;
    assert.ok(off.messages.every(message => !message.activities));
    assert.doesNotMatch(JSON.stringify(off), /Comparing plans|Second activity|Final update/);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
  const only = { conversation_id: ID, current_node: 'm39', mapping: {
    root: { id: 'root', parent: null, message: null }, m39: { id: 'm39', parent: 'root', message: textMessage('m39', 'assistant', '', { content: { content_type: 'thoughts', thoughts: [{ summary: 'Summary only', content: '' }] } }) }
  } };
  const g = fixture(only); try { const { value, error } = await g.collect({ outputFormat: 'json', includeActivity: true }); assert.ifError(error); assert.equal(value.messages[0].activities[0].title, 'Summary only'); assert.equal(value.messages[0].html, ''); } finally { g.close(); }
});

test('a singular source citation in an unmounted answer exports directly with all messages and no page scrolling', async () => {
  for (const outputFormat of ['html', 'pdf', 'json']) {
    const raw = conversation();
    raw.mapping.m1.message.content.parts = ['Before\n\n- **Install** the file. <Cite ref="turn7search0"/>\n\nAfter'];
    raw.mapping.m1.message.metadata = { content_references: [{ type: 'grouped_webpages', items: [
      { title: 'Documentation', url: 'https://example.com/docs', refs: ['turn7search0'] }
    ] }] };
    const f = fixture(raw); try {
      const { value, error } = await f.collect({ outputFormat, includeLinks: true });
      assert.ifError(error); assert.equal(value.collectionMethod, 'chatgpt-api');
      assert.equal(value.renderedMessages, undefined); assert.equal(value.messages.length, 40);
      assert.deepEqual(Array.from(value.messages, message => message.id), Array.from({ length: 40 }, (_, i) => `m${i}`));
      assert.match(value.messages[1].html, /https:\/\/example.com\/docs/); assert.match(value.messages[1].html, /Documentation/);
      assert.match(value.messages[1].html, /Before[\s\S]*After/); assert.doesNotMatch(value.messages[1].html, /Cite|Source link unavailable/);
      assert.equal(f.scrollWrites, 0); assert.equal(f.requests.length, 2);
    } finally { f.close(); }
  }
});

test('HTML continues past a stale response status and retains later replies without rescanning', async () => {
  const raw = conversation();
  raw.mapping.m1.message.status = 'in_progress';
  raw.mapping.m3.message.status = 'finished_partial';
  raw.mapping.m3.message.content.parts = ['Interrupted **answer**'];
  raw.mapping.m5.message.status = 'PRIVATE_UNKNOWN_STATUS';
  raw.mapping.m5.message.content.parts = [];
  raw.mapping.old.message.status = 'in_progress';
  raw.mapping.hidden.message.status = 'in_progress';
  const f = fixture(raw);
  try {
    await f.w.receive({ type: 'BEGIN_EXPORT', job: { format: 'html', filename: 'snapshot.html', options: { includeActivity: true } } });
    await f.clock.tickAsync(100);
    const status = (await f.w.receive({ type: 'PING' })).exportStatus;
    assert.equal(status.state, 'done', status.label);
    assert.equal(status.processed, 40);
    assert.equal(status.warnings, 1);
    assert.match(status.label, /2 earlier responses may be incomplete/);
    assert.deepEqual(Array.from(status.sourceDiagnostic.examples, entry => entry.messagePosition), [6]);
    assert.equal(status.sourceDiagnostic.examples[0].response.state, 'unknown');
    assert.equal(status.sourceDiagnostic.examples[0].response.hasContent, false);
    const data = f.sent.find(req => req.type === 'EXPORT_READY').data;
    assert.deepEqual(Array.from(data.messages, m => m.id), Array.from({ length: 40 }, (_, i) => 'm' + i));
    assert.equal(data.messages[1].responseNote, 'in_progress');
    assert.equal(data.messages[3].responseNote, 'partial');
    assert.equal(data.messages[5].htmlWarnings.RESPONSE_UNFINISHED, 1);
    assert.match(data.messages[1].html, /Plans compared/);
    assert.match(data.messages[3].html, /Interrupted <strong>answer/);
    assert.match(data.messages[5].html, /No saved content/);
    assert.equal(data.partialExport, undefined);
    const html = f.w.ChatArchiveRenderers.html(data, { includeActivity: true });
    assert.match(html, /Message 0.*Earlier snapshot.*Interrupted response.*Interrupted.*Message may be incomplete.*Message 39/s);
    assert.doesNotMatch(html + JSON.stringify(status), /PRIVATE|HIDDEN RECORD|OLD ALTERNATIVE|Wait for the response/);
    assert.equal(f.scrollWrites, 0); assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

test('answer 124 is marked as a source snapshot without claiming lost export content', async () => {
  const { raw } = longConversation();
  const saved = raw.mapping.m123.message;
  const f = fixture(raw);
  try {
    for (const status of ['in_progress', 'finished_partial']) {
      saved.status = status;
      const { value: data, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      assert.equal(data.messages.length, 185);
      assert.equal(data.messages[123].id, 'm123');
      assert.equal(data.messages[184].id, 'm184');
      assert.equal(data.htmlWarnings, undefined);
      assert.equal(data.responseNotes, 1);
      const doc = new JSDOM(f.w.ChatArchiveRenderers.html(data)).window.document;
      assert.equal(doc.querySelector('.export-source-note a').hash, '#message-124');
      assert.equal(doc.querySelector('.export-warning'), null);
      assert.match(doc.querySelector('#message-124 .export-source-state').textContent, /may be incomplete/);
      assert.match(doc.querySelector('#message-124 .message').textContent, /Message 123/);
    }
    saved.status = 'in_progress';
    saved.end_turn = true;
    saved.metadata = { finish_details: { type: 'stop' } };
    const completed = await f.collect({ outputFormat: 'html' });
    assert.ifError(completed.error);
    assert.equal(completed.value.responseNotes, undefined);
    assert.equal(completed.value.htmlWarnings, undefined);
    assert.equal(completed.value.messages.length, 185);
    assert.equal(f.scrollWrites, 0);
    assert.equal(f.requests.length, 6);
  } finally { f.close(); }
});

test('empty in_progress record 124 leaves the question and all later messages in order', async () => {
  const { raw } = longConversation();
  const saved = raw.mapping.m123.message;
  saved.status = 'in_progress';
  saved.content.parts = [' \n'];
  const f = fixture(raw);
  try {
    const { value: data, error } = await f.collect({ outputFormat: 'html', includeTimestamps: true });
    assert.ifError(error);
    assert.equal(data.htmlWarnings, undefined);
    assert.equal(data.responseNotes, undefined);
    assert.equal(data.messages.length, 184);
    assert.ok(data.messages.every((m, i) => m.order === i && m.id === 'm' + (i < 123 ? i : i + 1)));
    const doc = new JSDOM(f.w.ChatArchiveRenderers.html(data)).window.document;
    assert.match(doc.querySelector('#message-123 .export-source-state').textContent, /No saved reply text/);
    assert.equal(doc.querySelectorAll('.export-source-state').length, 1);
    assert.match(doc.querySelector('#message-124 .message').textContent, /Message 124/);
    assert.match(doc.querySelector('#message-184 .message').textContent, /Message 184/);
    assert.doesNotMatch(doc.body.textContent, /No saved content|Message may be incomplete/);
    assert.equal(f.requests.length, 2);
    assert.equal(f.scrollWrites, 0);

    const page = f.w.document.querySelector('main > div');
    page.setAttribute('data-chatgpt-selection-message-id', 'm123');
    page.innerHTML = '<p>Available on the page</p>';
    const recovered = await f.collect({ outputFormat: 'html' });
    assert.ifError(recovered.error);
    assert.equal(recovered.value.htmlWarnings, undefined);
    assert.equal(recovered.value.messages.length, 185);
    assert.match(recovered.value.messages[123].html, /Available on the page/);
    assert.equal(recovered.value.messages[123].responseExtended, true);
    assert.doesNotMatch(f.w.ChatArchiveRenderers.html(recovered.value), /No saved reply text/);

    page.remove();
    await f.w.receive({ type: 'BEGIN_EXPORT', job: { format: 'html', filename: 'empty.html', options: {} } });
    await f.clock.tickAsync(100);
    const status = (await f.w.receive({ type: 'PING' })).exportStatus;
    assert.equal(status.state, 'done', status.label);
    assert.equal(status.processed, 184);
    assert.ok(!status.warnings && !status.sourceDiagnostic);
    assert.equal(f.sent.find(req => req.type === 'EXPORT_READY').data.messages.at(-1).id, 'm184');
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('empty historical records yield to a reply in the same turn and preserve its activity', async () => {
  const raw = conversation();
  raw.mapping.m1.message.status = 'in_progress';
  raw.mapping.m1.message.content.parts = [];
  raw.mapping.stub = { id: 'stub', parent: 'm1', message: textMessage('stub', 'assistant', '', { status: 'in_progress' }) };
  raw.mapping.reply = { id: 'reply', parent: 'stub', message: textMessage('reply', 'assistant', 'Actual reply') };
  raw.mapping.m2.parent = 'reply';
  const f = fixture(raw);
  try {
    const options = { outputFormat: 'html', includeActivity: true };
    const { value: data, error } = await f.collect(options);
    assert.ifError(error);
    assert.equal(data.htmlWarnings, undefined);
    assert.equal(data.messages.length, 40);
    assert.equal(data.messages[1].id, 'reply');
    assert.equal(data.messages[1].activities.length, 2);
    const html = f.w.ChatArchiveRenderers.html(data, options);
    assert.match(html, /Comparing plans.*Reviewing.*Actual reply.*Message 2/s);
    assert.doesNotMatch(html, /No saved reply text|No saved content|OLD ALTERNATIVE|RAW ANALYSIS/);

    raw.mapping.m2.parent = 'stub';
    raw.mapping.working.message.status = 'in_progress';
    const activity = await f.collect(options);
    assert.ifError(activity.error);
    assert.equal(activity.value.messages.length, 40);
    assert.equal(activity.value.messages[1].activities.length, 2);
    assert.equal(activity.value.messages[1].html, '');
    assert.equal(activity.value.htmlWarnings.total, 1);
    assert.equal(activity.value.htmlWarnings.examples[0].codes.ACTIVITY_UNFINISHED, 1);
    assert.equal(activity.value.htmlWarnings.examples[0].response, undefined);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('empty historical records do not block other mounted replies, image-only answers or saved text', async () => {
  const raw = conversation();
  for (const i of [1, 3, 5, 7]) {
    const saved = raw.mapping['m' + i].message;
    saved.status = 'in_progress';
    saved.content.parts = [];
  }
  raw.mapping.m7.message.content.text = 'Saved **reply**';
  const f = fixture(raw);
  try {
    const src = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png')).toString('base64');
    f.w.document.querySelector('main').innerHTML = '<div data-chatgpt-selection-message-id="m1"><p> </p></div>' +
      '<div data-chatgpt-selection-message-id="m3"><p>Mounted reply</p></div>' +
      '<div data-chatgpt-selection-message-id="m5"><img alt="Illustration" src="' + src + '" width="320" height="180"></div>';
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.htmlWarnings, undefined);
    assert.equal(data.messages.length, 39);
    assert.equal(data.renderedMessages, 2);
    assert.equal(data.messages[2].id, 'm3');
    assert.match(data.messages[2].html, /Mounted reply/);
    assert.equal(data.messages[4].id, 'm5');
    assert.ok(data.messages[4].html.includes(src));
    const doc = new JSDOM(f.w.ChatArchiveRenderers.html(data)).window.document;
    assert.match(doc.querySelector('#message-5 .export-source-state').textContent, /additional content from the page/);
    assert.equal(data.messages[6].id, 'm7');
    assert.match(data.messages[6].html, /Saved <strong>reply/);
    assert.equal(f.scrollWrites, 0);
    assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

test('empty historical records leave one generated image with the activity of its own turn', async () => {
  const raw = conversation();
  raw.mapping.m1.message.status = 'in_progress';
  raw.mapping.m1.message.content.parts = [''];
  raw.mapping.image = { id: 'image', parent: 'm1', message: textMessage('image', 'tool', '', { channel: 'final',
    content: { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'sediment://fixture-image' }] } }) };
  raw.mapping.m2.parent = 'image';
  const f = fixture(raw);
  try {
    const png = fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png'));
    f.w.URL.createObjectURL = () => 'blob:fixture'; f.w.URL.revokeObjectURL = () => {}; f.w.Image = class { async decode() {} };
    const originalFetch = f.w.fetch;
    let downloads = 0;
    f.w.fetch = async (url, init) => {
      if (url.endsWith('/attachment/fixture-image/download')) return new Response(JSON.stringify({ download_url: 'https://images.example.com/generated.png' }), { headers: { 'content-type': 'application/json' } });
      if (url !== 'https://images.example.com/generated.png') return originalFetch(url, init);
      downloads++;
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    };
    const { value: data, error } = await f.collect({ outputFormat: 'html', includeActivity: true });
    assert.ifError(error);
    assert.equal(data.htmlWarnings, undefined);
    assert.equal(data.messages.length, 40);
    assert.equal(data.messages[1].id, 'image');
    assert.equal(data.messages[1].activities.length, 2);
    assert.match(data.messages[1].html, /data:image\/png;base64,/);
    assert.equal(downloads, 1);
    assert.doesNotMatch(f.w.ChatArchiveRenderers.html(data), /No saved reply text|No saved content/);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('empty historical records keep real attachments and correctly number later failures and live snapshots', async () => {
  const raw = conversation();
  for (const i of [1, 3, 5, 7, 39]) {
    const saved = raw.mapping['m' + i].message;
    saved.status = i === 5 ? 'finished_partial' : i === 7 ? 'failed' : 'in_progress';
    saved.content.parts = [''];
  }
  raw.mapping.m3.message.metadata = { attachments: [{ name: 'result.pdf' }] };
  const f = fixture(raw);
  try {
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.messages.length, 39);
    assert.match(data.messages[2].html, /result\.pdf/);
    assert.equal(data.responseNotes, 1);
    assert.equal(data.htmlWarnings.total, 3);
    assert.deepEqual(Array.from(data.htmlWarnings.examples, e => e.messagePosition), [5, 7, 39]);
    assert.equal(data.htmlWarnings.examples[0].response.state, 'partial');
    assert.equal(data.htmlWarnings.examples[1].response.state, 'failed');
    assert.equal(data.htmlWarnings.examples[2].codes.RESPONSE_IN_PROGRESS, 1);
    const doc = new JSDOM(f.w.ChatArchiveRenderers.html(data)).window.document;
    assert.deepEqual(Array.from(doc.querySelectorAll('#export-warnings a'), a => a.hash), ['#message-5', '#message-7', '#message-39']);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('only matching, longer page text can supplement a previous saved response', async () => {
  const raw = conversation();
  const saved = raw.mapping.m3.message;
  saved.status = 'finished_partial';
  const f = fixture(raw);
  try {
    const page = f.w.document.querySelector('main > div');
    page.setAttribute('data-chatgpt-selection-message-id', 'm3');
    page.innerHTML = '<p>Original sentence. Extra words.</p>';
    for (const [text, extended] of [['Original sentence.', true], ['', true], ['Different sentence.', false],
      ['Original sentence. Extra words. Saved ending.', false], ['Original **sentence.**', false]]) {
      saved.content.parts = [text];
      const { value: data, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      const item = data.messages[3];
      assert.equal(item.responseNote, 'partial');
      assert.equal(!!item.responseExtended, extended);
      assert.equal(data.htmlWarnings, undefined);
      if (extended) assert.match(item.html, /Original sentence\. Extra words\./);
      else if (text.includes('**')) assert.match(item.html, /<strong>sentence\.<\/strong>/);
      else assert.ok(item.html.includes(text));
      assert.equal(data.messages.at(-1).id, 'm39');
    }
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('trailing hidden records do not conceal an active reply, partial results or failures', async () => {
  const raw = conversation();
  raw.mapping.trailer = { id: 'trailer', parent: 'm39', message: textMessage('trailer', 'user', 'PRIVATE_SKIP',
    { metadata: { is_visually_hidden_from_conversation: true } }) };
  raw.current_node = 'trailer';
  const saved = raw.mapping.m39.message;
  const f = fixture(raw);
  try {
    for (const [status, expected] of [['in_progress', 'in_progress'], ['finished_partial', 'partial'], ['failed', 'failed'], ['PRIVATE_STATE', 'unknown']]) {
      saved.status = status;
      const { value: data, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      const report = data.htmlWarnings;
      assert.equal(report.total, 1);
      const example = report.examples[0];
      assert.equal(example.messagePosition, 40);
      assert.equal(example.codes[status === 'in_progress' ? 'RESPONSE_IN_PROGRESS' : 'RESPONSE_UNFINISHED'], 1);
      assert.equal(example.response.state, expected);
      assert.equal(example.response.earlier, false);
      assert.equal(example.response.hasContent, true);
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE|m39|Message 39/);
      assert.equal(data.messages.length, 40);
    }
  } finally { f.close(); }
});

test('HTML labels a current in-progress snapshot and incomplete activity without affecting strict exports', async () => {
  const raw = conversation();
  raw.mapping.working.message.status = 'in_progress';
  raw.mapping.m39.message.status = 'in_progress';
  const f = fixture(raw);
  try {
    const { value, error } = await f.collect({ outputFormat: 'html', includeActivity: true });
    assert.ifError(error);
    assert.equal(value.messages.length, 40);
    assert.equal(value.messages[1].htmlWarnings.ACTIVITY_UNFINISHED, 1);
    assert.equal(value.messages.at(-1).htmlWarnings.RESPONSE_IN_PROGRESS, 1);
    const html = f.w.ChatArchiveRenderers.html(value, { includeActivity: true });
    assert.match(html, /Activity may be incomplete.*Reviewing.*In-progress snapshot.*Message 39/s);
    const strict = await f.collect({ outputFormat: 'pdf' });
    assert.match(strict.error.message, /Wait for the response/);
    raw.mapping.m39.message.status = 'finished_successfully';
    const complete = await f.collect({ outputFormat: 'html', includeActivity: false });
    assert.ifError(complete.error); assert.equal(complete.value.htmlWarnings, undefined);
  } finally { f.close(); }
});

test('706 synthetic component failures across 49 messages keep their icons, text and four exact images', async () => {
  // The report gives positions and counts for the first twelve examples only.
  // The values and remaining distribution here are synthetic.
  const { raw } = longConversation();
  const rows = [[2,27,31], [4,0,0], [6,1,4], [8,11,3], [10,4,0], [14,14,14],
    [16,5,2], [18,11,4], [20,7,0], [22,23,27], [24,14,12], [26,11,10]];
  for (let i = 0; i < 37; i++) rows.push([28 + i * 2, 6, i < 23 ? 7 : 6]);
  const icons = ['check', 'CircleAlert', 'watch', 'pause-circle', 'arrow-right', 'lightbulb', 'cloud-sun-rain', 'star', 'shield-check'];
  for (const [position, n, m] of rows) {
    const parts = Array.from({ length: n }, (_, i) => '<icon size="md" name="' + icons[i % icons.length] + '"/>');
    for (let i = 0; i < m; i++) parts.push(i % 2 ? '<text size=lg weight=medium>Keep ' + i + '</text>'
      : '<text color="theme-future" weight="bold">Keep ' + i + '</text>');
    raw.mapping['m' + (position - 1)].message.content.parts = ['<card>Card ' + position + parts.join('') + '</card>'];
  }
  const saved = raw.mapping.m3.message;
  saved.content.parts = ['<row><AsyncImage query="  Plain  "/><AsyncImage __resolutionId="image-2"/>' +
    '<AsyncImage ref="turn2image1"/><AsyncImage imageUrl="https://images.example.com/direct.png"/></row>'];
  const { bundle } = require('./fixtures/dil-images.cjs')();
  bundle.appData.opGenui.componentResults['image-2'].state.images = [{ content_url: 'https://images.example.com/bound.png' }];
  saved.metadata = { model_dil_v2: bundle, content_references: [{ type: 'image_group', images: [
    { image_search_query: 'Plain', image_result: { content_url: 'https://images.example.com/plain.png' } },
    { refs: ['turn2image1'], image_result: { content_url: 'https://images.example.com/ref.png' } }
  ] }] };
  const f = fixture(raw);
  try {
    f.w.document.querySelector('main').replaceChildren();
    const png = fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png'));
    f.w.URL.createObjectURL = () => 'blob:fixture'; f.w.URL.revokeObjectURL = () => {}; f.w.Image = class { async decode() {} };
    const originalFetch = f.w.fetch, images = [];
    f.w.fetch = async (url, init) => {
      if (!url.startsWith('https://images.example.com/')) return originalFetch(url, init);
      images.push(url.split('/').pop()); return new Response(png, { headers: { 'content-type': 'image/png' } });
    };
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.htmlWarnings?.total || 0, 0);
    assert.equal(data.messages.length, 185);
    assert.equal(data.embeddedImages, 4);
    assert.deepEqual(images.sort(), ['bound.png', 'direct.png', 'plain.png', 'ref.png']);
    for (const [position, n, m] of rows) {
      const html = data.messages[position - 1].html;
      assert.equal((html.match(/data-export-icon/g) || []).length, n);
      assert.equal((html.match(/Keep \d+/g) || []).length, m);
      assert.doesNotMatch(html, /Unsupported component|theme-future|Image unavailable/);
    }
    assert.equal(f.scrollWrites, 0);
    assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

test('modern card styles degrade independently and inert wrappers keep nested text without executing code', async () => {
  const raw = conversation();
  raw.mapping.m1.message.content.parts = ['<card gap=2><row align=start wrap=wrap><box flex=1 gap={1}>' +
    '<title size=lg><Entity value="Title" category=book/></title><badge color=success>Available</badge>' +
    '<stack><Link url="https://example.org/item">Source</Link><separator/><pill>Details</pill></stack>' +
    '<text color={window.alert("PRIVATE_COLOR")} weight="bold">Important</text>' +
    '<icon name="cloud-sun-rain"/><icon name="telescope-mount" size={18} color="var(--PRIVATE)"/>' +
    '<icon name="watch" size="3xl" color="#0ea5e9"/><text size="bad" color="url(PRIVATE)">Last</text>' +
    '</box></row></card>'];
  const f = fixture(raw);
  try {
    f.w.alert = () => assert.fail('component code executed');
    for (const includeLinks of [true, false]) {
      const { value, error } = await f.collect({ outputFormat: 'html', includeAssistantImages: false, includeLinks });
      assert.ifError(error);
      assert.equal(value.htmlWarnings, undefined);
      const html = value.messages[1].html, doc = new JSDOM(html).window.document;
      assert.match(doc.body.textContent, /Title.*Available.*Source.*Details.*Important.*telescope mount.*Last/s);
      assert.doesNotMatch(html, /PRIVATE|window\.alert|var\(|url\(|Unsupported component|<script/);
      assert.equal(doc.querySelector('a')?.href, includeLinks ? 'https://example.org/item' : undefined);
      assert.equal(doc.querySelector('[data-d-component="row"]').style.flexWrap, 'wrap');
      assert.equal(doc.querySelector('[data-d-component="title"]').style.fontSize, '18px');
      assert.ok([...doc.querySelectorAll('[data-d-component="text"]')].some(el => el.textContent === 'Important' && el.style.fontWeight === '700'));
      assert.equal(doc.querySelectorAll('[data-export-icon]').length, 3);
      assert.equal(value.embeddedImages || 0, 0);
    }
    assert.equal(f.requests.length, 4);
  } finally { f.close(); }
});

test('a partial page copy cannot replace an available image in a group with one missing reference', async () => {
  const raw = conversation();
  const png = fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png'));
  const saved = raw.mapping.m39.message;
  saved.content.parts = ['<card>Saved group<AsyncImageGroup query={["First","Missing","Last"]}/></card>'];
  saved.metadata = { content_references: [{ type: 'image_group', images: ['First', 'Last'].map(query =>
    ({ image_search_query: query, image_result: { content_url: 'https://images.example.com/' + query + '.png' } })) }] };
  const f = fixture(raw);
  try {
    f.w.URL.createObjectURL = () => 'blob:fixture'; f.w.URL.revokeObjectURL = () => {}; f.w.Image = class { async decode() {} };
    const original = f.w.fetch;
    f.w.fetch = async (url, init) => url.startsWith('https://images.example.com/')
      ? new Response(png, { headers: { 'content-type': 'image/png' } }) : original(url, init);
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.embeddedImages, 2);
    assert.equal(data.htmlWarnings.total, 1);
    assert.equal(data.htmlWarnings.examples[0].components[0].component, 'AsyncImageGroup');
    assert.match(data.messages.at(-1).html, /Saved group.*data:image.*Image unavailable.*data:image/s);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('fallbackMarkdown restores the missing part of the same answer without dropping saved text, images or links', async () => {
  const raw = conversation();
  const saved = raw.mapping.m1.message;
  saved.content.parts = ['Begin\n\n<box><text>Known</text><FutureWidget value="PRIVATE"/></box>\n\nEnd'];
  saved.metadata = { model_dil_v2: { fallbackMarkdown: 'Begin\n\nKnown **restored**\n\nEnd' } };
  const f = fixture(raw);
  try {
    const get = async () => {
      const { value, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      return value;
    };
    const restored = await get();
    assert.equal(restored.htmlWarnings, undefined);
    assert.match(restored.messages[1].html, /Begin.*Known <strong>restored.*End/s);
    for (const fallback of ['Other answer', 'Begin Known End', 'Begin Known <script>PRIVATE</script> End', 'Begin Known End extra']) {
      saved.metadata.model_dil_v2.fallbackMarkdown = fallback;
      const data = await get();
      assert.equal(data.htmlWarnings.total, 1);
      assert.match(data.messages[1].html, /Begin.*Known.*Unsupported component.*End/s);
      assert.doesNotMatch(JSON.stringify(data), /PRIVATE|Other answer/);
    }
    saved.content.parts = ['Begin <box>Known <NewWidget/><OtherWidget/></box> End'];
    saved.metadata.model_dil_v2.fallbackMarkdown = 'Begin Known restored pair End';
    const pair = await get();
    assert.equal(pair.htmlWarnings, undefined);
    assert.match(pair.messages[1].html, /Known restored pair End/);
    saved.metadata.model_dil_v2.fallbackMarkdown = 'Begin Known restored End';
    saved.content.parts = ['Begin\n\n<card>[Known](https://example.org/real)<FutureWidget/></card>\n\nEnd'];
    const links = await get();
    assert.match(links.messages[1].html, /example.org\/real/);
    assert.match(links.messages[1].html, /Known.*restored.*End/s);
    assert.equal(links.htmlWarnings, undefined);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('repair just the gaps in a mixed gallery and unknown components using the same saved reply', async () => {
  const raw = conversation(), saved = raw.mapping.m1.message, f = fixture(raw);
  const png = fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png'));
  const url = i => 'https://images.example.com/' + i + '.png';
  saved.content.parts = ['<card>[Known](https://example.org/real) <NewWidget/><OtherWidget/> ' +
    'Gallery <AsyncImageGroup refs={["first","conflict","missing"]}/> End</card>'];
  const alt = prefix => prefix + ' restored pair Gallery ' + [1,2,3].map(i => '![figure ' + i + '](' + url(i) + ')').join(' ') + ' End';
  saved.metadata = { model_dil_v2: { fallbackMarkdown: alt('Known') },
    content_references: [{ type: 'image_group', images: [1,2,4].map(i =>
      ({ ref: i === 1 ? 'first' : 'conflict', image_result: { content_url: url(i) } })) }] };
  const original = f.w.fetch, fetched = [];
  f.w.URL.createObjectURL = () => 'blob:fixture'; f.w.URL.revokeObjectURL = () => {}; f.w.Image = class { async decode() {} };
  f.w.fetch = async (input, init) => {
    if (!input.startsWith('https://images.example.com/')) return original(input, init);
    fetched.push(input);
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  };
  try {
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.htmlWarnings, undefined);
    assert.deepEqual(fetched.sort(), [1,2,3].map(url));
    assert.match(data.messages[1].html, /example.org\/real.*Known.*restored pair.*Gallery.*data:image.*figure 2.*figure 3.*End/s);
    assert.doesNotMatch(data.messages[1].html, /data-export-gap|unavailable|Unsupported|placeholder/);
    for (const wrong of [alt('Unrelated'), alt('Known').replace(url(1), url(9)), alt('Known').replace('![figure 2](' + url(2) + ')','')]) {
      fetched.length = 0;
      saved.metadata.model_dil_v2.fallbackMarkdown = wrong;
      const { value, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      assert.equal(value.htmlWarnings.total, 4);
      assert.deepEqual(fetched, [url(1)]);
      assert.doesNotMatch(value.messages[1].html, /Unrelated|restored pair/);
    }
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

function visualFixture(markup) {
  const raw = conversation(), saved = raw.mapping.m39.message, f = fixture(raw), w = f.w;
  saved.content.parts = ['<box>Left <Unrecognized/> Right</box>'];
  const root = w.document.querySelector('[data-chatgpt-selection-message-id="m39"]');
  root.innerHTML = markup;
  const png = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png')).toString('base64');
  const capture = { root, saved, frames: [], duringDecode() {}, ...f };
  for (const el of root.querySelectorAll('*')) el.getBoundingClientRect = () => ({ width: 120, height: 90 });
  w.URL.createObjectURL = () => 'blob:fixture'; w.URL.revokeObjectURL = () => {};
  w.Image = class {
    async decode() {
      if (this.src.startsWith('data:image/svg+xml')) {
        capture.frames.push(decodeURIComponent(this.src.split(',').slice(1).join(',')));
        capture.duringDecode();
      }
    }
    removeAttribute() {}
  };
  w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {}, getImageData: () => ({ data: [0,0,0,255] }) });
  w.HTMLCanvasElement.prototype.toDataURL = () => png;
  return capture;
}

test('HTML embeds only the unsupported card as PNG without page controls, requests or hidden metadata', async () => {
  const f = visualFixture('Left <div data-d-component="weather" title="PRIVATE_ATTRIBUTE" style="color:blue;background-image:url(https://private.invalid/secret)">' +
    '<b>Forecast</b><span hidden>PRIVATE_HIDDEN</span><span style="display:none">PRIVATE_CSS</span>' +
    '<input value="PRIVATE_INPUT"><script>PRIVATE_SCRIPT</script><span class="sr-only">PRIVATE_READER</span>' +
    '<div style="position:fixed">PRIVATE_DIALOG</div></div> Right');
  try {
    f.saved.content.parts = ['<card>[Left](https://example.org/link) <FutureWeather/> Right</card>'];
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.htmlWarnings, undefined);
    assert.equal(f.frames.length, 1);
    assert.match(f.frames[0], /Forecast/);
    assert.doesNotMatch(f.frames[0], /Left|Right|PRIVATE|private\.invalid|<script|<input/);
    assert.match(data.messages.at(-1).html, /example.org\/link.*Left.*data:image\/png;base64,.*ChatGPT component snapshot.*Right/s);
    assert.doesNotMatch(data.messages.at(-1).html, /PRIVATE|<foreignObject|export-unavailable|placeholder/);
    assert.equal(f.requests.length, 2);
    assert.equal(data.messages.length, 40);
  } finally { f.close(); }
});

test('an unsupported rich reference can use a matching visual without converting literal code', async () => {
  const f = visualFixture('Left <div data-d-component="forecast">Visual</div> Right');
  try {
    f.saved.content.parts = ['Left \uE200unknown\uE202PRIVATE_UNKNOWN\uE201 Right'];
    const { value, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(value.htmlWarnings, undefined);
    assert.match(value.messages.at(-1).html, /Left.*ChatGPT component snapshot.*Right/s);
    assert.doesNotMatch(value.messages.at(-1).html, /PRIVATE_UNKNOWN|Unsupported reference/);
    f.saved.content.parts = ['Left `[Unsupported reference]` Right'];
    const next = await f.collect({ outputFormat: 'html' });
    assert.ifError(next.error);
    assert.match(next.value.messages.at(-1).html, /<code>\[Unsupported reference\]<\/code>/);
    assert.equal(f.frames.length,1);
  } finally { f.close(); }
});

test('a purely graphical card with no extractable text can still fill a gap', async () => {
  const f = visualFixture('<div data-d-component="color-chip" style="background-color:rgb(18,56,82)"></div>');
  try {
    f.saved.content.parts = ['<card><ColorChip/></card>'];
    const { value, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(value.embeddedImages, 1);
    assert.match(value.messages.at(-1).html, /ChatGPT component snapshot/);
  } finally { f.close(); }
});

test('visual fallback skips mismatched elements, disabled images, missing cards and ambiguous IDs', async () => {
  for (const mode of ['different text','disabled','ambiguous','missing','multiple']) {
    const f = visualFixture('Left <div data-d-component="weather">Forecast</div> Right');
    try {
      if (mode === 'different text') f.root.firstChild.data = 'Another answer';
      if (mode === 'ambiguous') f.root.setAttribute('data-dil-message-id', 'ambiguous');
      if (mode === 'missing') f.root.remove();
      if (mode === 'multiple') f.root.querySelector('div').after(f.root.querySelector('div').cloneNode(true));
      const { value, error } = await f.collect({ outputFormat: 'html', includeAssistantImages: mode !== 'disabled' });
      assert.ifError(error);
      assert.deepEqual(f.frames, []);
      assert.equal(value.messages.length, 40);
      assert.doesNotMatch(value.messages.at(-1).html, /component snapshot/);
    } finally { f.close(); }
  }
});

test('failed rasterization or a replaced DOM node never inserts a stale snapshot or stops later messages', async () => {
  for (const mode of ['failed','replaced','changed']) {
    const f = visualFixture('Left <div data-d-component="visual">Visible</div> Right');
    try {
      f.duringDecode = () => {
        if (mode === 'failed') throw Error('Blocked canvas');
        if (mode === 'changed') f.root.firstElementChild.textContent = 'New revision';
        else f.root.firstElementChild.remove();
      };
      const { value, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      assert.equal(f.frames.length,1);
      assert.equal(value.messages.length,40);
      assert.doesNotMatch(value.messages.at(-1).html, /component snapshot/);
    } finally { f.close(); }
  }
});

test('a matching mounted answer can fill a missing image without replacing saved media or links', async () => {
  const raw = conversation(), saved = raw.mapping.m39.message, f = fixture(raw);
  const png = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png')).toString('base64');
  saved.content.parts = ['<card>[Start](https://example.org/keep) <AsyncImage src="' + png + '" alt="Saved"/>' +
    '<AsyncImageGroup refs={["missing"]}/> End</card>'];
  f.w.URL.createObjectURL = () => 'blob:fixture'; f.w.URL.revokeObjectURL = () => {}; f.w.Image = class { async decode() {} };
  const pageFigure = label => '<figure data-export-media><img alt="' + label + '" src="' + png + '"></figure>';
  try {
    const { data } = await f.w.ChatArchiveApi.collect({ outputFormat: 'html' }, () => {}, () => {}, undefined,
      async (expected, needed) => {
        assert.deepEqual(Array.from(needed), ['m39']);
        return new Map([['m39', { html: '<p>Start</p>' + pageFigure('Duplicate') + pageFigure('Recovered') + '<p>End</p>' }]]);
      });
    assert.equal(data.htmlWarnings, undefined);
    assert.equal(data.renderedMessages, 1);
    assert.match(data.messages.at(-1).html, /example.org\/keep.*Saved.*Recovered.*End/s);
    assert.doesNotMatch(data.messages.at(-1).html, /Duplicate|Image unavailable/);
    assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

test('component recovery keeps structural warnings for missing data, unsafe icons and unknown leaves', async () => {
  const raw = conversation();
  raw.mapping.m1.message.content.parts = [
    '<card><icon name="PRIVATE/SECRET"/><PrivateWidget value="PRIVATE_DATA"/><text>Keep</text></card>'];
  raw.mapping.m3.message.content.parts = ['<card><AsyncImage alt="Visible caption"/><AsyncImage query="PRIVATE_QUERY"/></card>'];
  const f = fixture(raw);
  try {
    const { value, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    const report = value.htmlWarnings;
    assert.equal(report.total, 4);
    assert.equal(report.messages, 2);
    assert.equal(report.examples[0].codes.ICON_NAME_UNSUPPORTED, 1);
    assert.equal(report.examples[0].codes.UNSUPPORTED_COMPONENT, 1);
    assert.equal(report.examples[0].components[0].component, 'icon');
    assert.equal(report.examples[1].components[0].component, 'AsyncImage');
    assert.equal(report.examples[1].codes.IMAGE_QUERY_MISSING, 1);
    assert.equal(report.examples[1].codes.IMAGE_REFERENCE_NOT_FOUND, 1);
    assert.match(value.messages[1].html, /Keep/);
    assert.match(value.messages[3].html, /Image unavailable.*Visible caption/);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE|SECRET|caption|Keep|PrivateWidget/);
    assert.doesNotMatch(JSON.stringify(value.messages), /PRIVATE|SECRET|PrivateWidget|componentIssues/);
    assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

test('an unavailable card leaves a warning in place without truncating the conversation', async () => {
  const raw = conversation();
  raw.mapping.m1.message.content.parts = ['Before <card><text>Keep this</text><AsyncImage query="PRIVATE"/><text>And this</text></card> After'];
  const f = fixture(raw);
  try {
    const { value, error } = await f.collect({ outputFormat: 'html', includeActivity: true });
    assert.ifError(error);
    assert.equal(value.messages.length, 40);
    assert.equal(value.htmlWarnings.total, 1);
    assert.equal(value.messages[1].htmlWarnings.IMAGE_REFERENCE_NOT_FOUND, 1);
    assert.match(value.messages[1].html, /Before.*Keep this.*Image unavailable.*And this.*After/s);
    const html = f.w.ChatArchiveRenderers.html(value, { includeActivity: true });
    assert.match(html, /Some content was unavailable in 1 message/);
    assert.match(html, /Message 0.*Comparing plans.*Message 39/s);
    assert.doesNotMatch(html, /PRIVATE|<AsyncImage|export-image-placeholder/);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('saved HTML works without DOM bubbles and safely renders navigation references with link settings', async () => {
  const raw = conversation(), token = '\uE200navlist\uE202PRIVATE_ID\uE201';
  raw.mapping.m1.message.content.parts = ['Before ' + token + ' after'];
  raw.mapping.m1.message.metadata = { content_references: [
    { type: 'navlist', matched_text: token, items: [
      { title: 'Read more', url: 'https://example.org/article' }, { title: 'Not safe', url: 'javascript:alert(0)' },
      { title: 'Duplicate', href: 'https://example.org/article' }, null
    ] },
    { type: 'image_group', images: [], matched_text: '\uE200unused\uE201' }
  ] };
  const f = fixture(raw);
  try {
    f.w.document.querySelector('main').replaceChildren();
    const ping = await f.w.receive({ type: 'PING' });
    assert.equal(ping.count, 0); assert.equal(ping.savedChat, true);
    for (const includeLinks of [true, false]) {
      const { value, error } = await f.collect({ outputFormat: 'html', includeLinks });
      assert.ifError(error);
      assert.equal(value.messages.length, 40);
      const answer = value.messages[1].html;
      assert.equal(value.htmlWarnings, undefined);
      assert.match(answer, /Before .*Read more.* after/s);
      assert.doesNotMatch(answer, /PRIVATE|javascript|Duplicate|Not safe/);
      assert.equal(answer.includes('https://example.org/article'), includeLinks);
    }
  } finally { f.close(); }
});

test('a card over its rendering limit and an empty image URL stay isolated from the rest of the chat', async () => {
  const raw = conversation();
  const values = '[' + Array(200).fill('1').join(',') + ']';
  raw.mapping.m1.message.content.parts = [
    `First\n\n<card>{#each ${values} as a}{#each ${values} as b}<text>{a+b}</text>{/each}{/each}</card>\n\nLast`
  ];
  raw.mapping.m3.message.content.parts = ['Before ![Broken]() after'];
  const f = fixture(raw);
  try {
    f.w.document.querySelector('main').insertAdjacentHTML('afterbegin', '<div data-turn-key="x"><div data-web-image-tile></div></div>');
    assert.equal((await f.w.receive({ type: 'PING' })).savedChat, true);
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.messages.length, 40);
    assert.equal(data.messages[1].htmlWarnings.COMPONENT_LIMIT, 1);
    assert.match(data.messages[1].html, /First.*Unsupported component.*Last/s);
    assert.equal(data.messages[3].htmlWarnings.IMAGE_REFERENCE_NOT_FOUND, 1);
    assert.match(data.messages[3].html, /Before .*Image unavailable.* after/s);
    assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

test('mixed HTML keeps prose, code, good siblings and later messages without exposing unsupported data', async () => {
  const raw = conversation();
  raw.mapping.m1.message.content.parts = [
    'Start\n\n<card><text>First</text><FutureWidget value="PRIVATE_DATA"/><icon name="unsupported"/><text>Last</text></card>',
    { content_type: 'future_attachment', text: 'PRIVATE_ATTACHMENT' },
    { content_type: 'text', text: 'End\n\n`<AsyncImage query="literal"/>`' }
  ];
  raw.mapping.m3.message.content = { content_type: 'future_response', payload: 'PRIVATE_RECORD' };
  raw.mapping.m5.message.content.parts = ['Before <Cite refs={window.alert(1)}/> after'];
  raw.mapping.m7.message.metadata = { content_references: { private: 'PRIVATE_METADATA' } };
  raw.mapping.working.message.content.parts = ['Working \uE200opaque\uE202PRIVATE_TOKEN\uE201 after'];
  const f = fixture(raw);
  try {
    const { value: data, error } = await f.collect({ outputFormat: 'html', includeActivity: true });
    assert.ifError(error);
    assert.equal(data.messages.length, 40);
    assert.equal(data.htmlWarnings.messages, 4);
    assert.match(data.messages[1].html, /Start.*First.*Unsupported component.*Last.*Unsupported attachment.*End.*literal/s);
    assert.match(data.messages[1].activities[1].html, /Working .*Unsupported reference.*after/);
    assert.match(data.messages[3].html, /Unsupported message/);
    assert.match(data.messages[5].html, /Before .*Unsupported component.* after/);
    assert.match(data.messages[39].html, /Message 39/);
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE|FutureWidget|window.alert/);
    assert.equal(f.requests.length, 2);
  } finally { f.close(); }
});

function mountedCards() {
  const raw = conversation();
  raw.current_node = 'm3';
  for (const id of ['m1', 'm3']) raw.mapping[id].message.content.parts = ['Saved ' + id + '\n\n<card><AsyncImage query="unavailable"/></card>'];
  const f = fixture(raw);
  // Four unambiguous messages plus two unidentified bubbles and two
  // multi-record search units, as in the reported before-images diagnostic.
  f.w.document.querySelector('main').innerHTML = read('tests/fixtures/mounted-cards.html');
  return f;
}

test('HTML exports four messages and both exact cards from eight mounted elements', async () => {
  const f = mountedCards();
  try {
    const extractor = f.w.ChatArchiveExtractor;
    const ids = extractor.nodes().map(node => extractor.sourceIdentityOf(node));
    assert.equal(ids.length, 8);
    assert.equal(ids.filter(m => m.ambiguous).length, 2);
    assert.equal(ids.filter(m => !m.id && !m.ambiguous).length, 2);
    const roots = [];
    f.w.ChatArchiveMedia.waitForImages = async getRoots => {
      for (const { node } of getRoots()) roots.push(extractor.sourceIdOf(node));
    };
    await f.w.receive({ type: 'BEGIN_EXPORT', job: { format: 'html', filename: 'cards.html', options: { includeActivity: true } } });
    await f.clock.tickAsync(100);
    const status = (await f.w.receive({ type: 'PING' })).exportStatus;
    assert.equal(status.state, 'done', JSON.stringify(status.sourceDiagnostic || status.label));
    assert.deepEqual(roots, ['m1', 'm3']);
    const data = f.sent.find(r => r.type === 'EXPORT_READY').data;
    assert.deepEqual(Array.from(data.messages, m => m.id), ['m0', 'm1', 'm2', 'm3']);
    assert.equal(data.renderedMessages, 2);
    assert.equal(data.htmlWarnings, undefined);
    const html = f.w.ChatArchiveRenderers.html(data, { includeActivity: true });
    assert.match(html, /Message 0.*Checking.*Exact card 1.*Message 2.*Exact card 3/s);
    assert.doesNotMatch(html, /PAGE_|Image unavailable|AsyncImage/);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('an ambiguous wrapper contributes neither a guessed branch ID nor unrelated page activity', async () => {
  const f = mountedCards();
  try {
    const group = f.w.document.querySelector('[data-chatgpt-search-message-ids]');
    group.setAttribute('data-message-id', 'aux-page-id');
    group.setAttribute('data-dil-message-id', 'aux-other-id');
    group.insertAdjacentHTML('afterend', '<div><div class="group/activity-header"><button aria-expanded="true" aria-labelledby="aux">PAGE_HEADER</button></div><p>PAGE_WORKING</p></div>');
    const options = { outputFormat: 'html', includeActivity: true };
    const { value: data, error } = await f.collect(options);
    assert.ifError(error);
    assert.equal(data.renderedMessages, 2);
    assert.equal(data.messages[1].activities.length, 2);
    assert.doesNotMatch(JSON.stringify(data), /PAGE_|aux-page-id|aux-other-id/);

    // A single, unambiguous ID outside the active branch still blocks export.
    group.removeAttribute('data-dil-message-id');
    const next = await f.collect(options);
    assert.match(next.error.message, /displayed branch differs/);
  } finally { f.close(); }
});

test('an ambiguous target keeps its saved HTML while another card is restored before or after image loading', async () => {
  for (const phase of ['before', 'after']) {
    const f = mountedCards();
    try {
      const card = f.w.document.querySelector('[data-chatgpt-selection-message-id="m1"]');
      const conflict = () => card.setAttribute('data-dil-source-message-id', 'conflicting-id');
      if (phase === 'before') conflict();
      f.w.ChatArchiveMedia.waitForImages = async getRoots => {
        assert.equal(getRoots().length, phase === 'before' ? 1 : 2);
        if (phase === 'after') conflict();
      };
      const { value: data, error } = await f.collect({ outputFormat: 'html', waitForImages: true });
      assert.ifError(error);
      assert.equal(data.messages.length, 4);
      assert.equal(data.renderedMessages, 1);
      assert.equal(data.htmlWarnings.total, 1);
      assert.match(data.messages[1].html, /Saved m1.*Image unavailable/s);
      assert.match(data.messages[3].html, /Exact card 3/);
      assert.doesNotMatch(JSON.stringify(data), /Exact card 1|PAGE_|conflicting-id/);
    } finally { f.close(); }
  }
});

test('a verified mounted card can be recovered independently of unavailable earlier cards', async () => {
  const raw = conversation();
  for (const id of ['m1', 'm39']) raw.mapping[id].message.content.parts = ['<card><AsyncImage query="unavailable"/></card>'];
  const f = fixture(raw);
  try {
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.messages.length, 40);
    assert.equal(data.renderedMessages, 1); assert.equal(data.htmlWarnings.total, 1);
    assert.match(data.messages[1].html, /Image unavailable/);
    assert.match(data.messages[39].html, /Message 39/);
    assert.equal(data.messages[39].htmlWarnings, undefined);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('server failures and broken branches stop without DOM scrolling or partial handoff', async () => {
  for (const reason of ['server', 'branch']) {
    const raw = conversation();
    if (reason === 'branch') raw.mapping.m20.parent = 'missing';
    const f = fixture(raw); try {
      if (reason === 'server') f.w.fetch = async () => new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } });
      const { error, value } = await f.collect({ outputFormat: 'html', includeActivity: true });
      assert.equal(value, undefined); assert.match(error.message, /Automatic page scrolling is disabled/);
      assert.equal(f.scrollWrites, 0); assert.equal(f.sent.filter(request => request.type === 'EXPORT_READY').length, 0);
    } finally { f.close(); }
  }
});

test('saved display values recover link, entity and file references without interpreting markup or fetching labels', async () => {
  const raw = conversation();
  const entity = '\uE200entity\uE202["company","A & B","PRIVATE_DESCRIPTION"]\uE201';
  const file = '\uE200filecite\uE202PRIVATE_FILE\uE201';
  const site = '\uE200cite\uE202PRIVATE_SOURCE\uE201';
  const widget = '\uE200unknown\uE202PRIVATE_WIDGET\uE201';
  const alt = 'Label <script> ![X](https://images.example.com/never.png) **bold**';
  const answer = raw.mapping.m1.message;
  answer.content.parts = ['Before ' + [entity, file, site, widget].join(' then ') + ' after'];
  answer.metadata = { content_references: [
    { type: 'webpage', matched_text: site, href: 'https://example.com/page?a=b&c=d', title: 'Docs & FAQ' },
    { type: 'file', matched_text: file, file_name: 'Budget [2].pdf', file_id: 'PRIVATE_FILE' },
    { type: 'future_widget', matched_text: widget, alt, url: 'javascript:PRIVATE_ACTION' },
    { type: 'webpage', matched_text: 'unused', url: 'https://private.example/PRIVATE' }
  ] };
  const f = fixture(raw);
  try {
    for (const includeLinks of [true, false]) {
      const { value: data, error } = await f.collect({ outputFormat: 'html', includeLinks });
      assert.ifError(error);
      assert.equal(data.htmlWarnings, undefined);
      const doc = new JSDOM(data.messages[1].html).window.document;
      assert.match(doc.body.textContent, /Before A & B then \[File: Budget \[2\].pdf\] then \(Docs & FAQ\)/);
      assert.ok(doc.body.textContent.includes(alt + ' after'));
      assert.equal(doc.querySelectorAll('script,img,strong').length, 0);
      assert.equal(doc.querySelectorAll('a').length, Number(includeLinks));
      if (includeLinks) assert.equal(doc.querySelector('a').href, 'https://example.com/page?a=b&c=d');
      assert.doesNotMatch(data.messages[1].html, /PRIVATE|javascript:|\uE200/);
    }
    assert.equal(f.requests.length, 4);
  } finally { f.close(); }
});

test('only unique explicit citation IDs in the same message provide missing reference bindings', async () => {
  const raw = conversation();
  const answer = raw.mapping.m1.message;
  answer.content.parts = ['Start \uE200cite\uE202turn1view3\uE201 and \uE200filecite\uE202turn2file1\uE201 end'];
  const refs = [
    { type: 'webpage', title: 'Manual', url: 'https://example.org/docs', refs: [{ turn_index: 1, ref_type: 'view', ref_index: 3 }] },
    { type: 'file', file_name: 'Notes.pdf', refs: ['turn2file1'] },
    { type: 'file', file_name: 'PRIVATE_UNRELATED', refs: ['turn2file11'] }
  ];
  answer.metadata = { content_references: refs };
  const f = fixture(raw);
  try {
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.match(data.messages[1].html, /Start .*href="https:\/\/example.org\/docs".*Manual.* and \[File: Notes.pdf\] end/s);
    assert.equal(data.htmlWarnings, undefined);
    refs.push({ type: 'file', file_name: 'PRIVATE_CONFLICT', refs: ['turn2file1'] });
    const { value: ambiguous } = await f.collect({ outputFormat: 'html' });
    assert.equal(ambiguous.htmlWarnings.total, 1);
    assert.equal(ambiguous.htmlWarnings.examples[0].references[0].marker, 'filecite');
    assert.doesNotMatch(JSON.stringify(ambiguous), /PRIVATE|turn2file|Notes.pdf/);
    assert.equal(f.requests.length, 4);
  } finally { f.close(); }
});

test('unrecognized inline references can use a verified answer only when the surrounding prose survives', async () => {
  const raw = conversation();
  const token = '\uE200future\uE202PRIVATE_ID\uE201';
  raw.mapping.m39.message.content.parts = ['Before ' + token + ' between ' + token + ' after'];
  const f = fixture(raw);
  try {
    const node = f.w.document.querySelector('main > div');
    for (const text of ['Before link between product after', 'Before link between product', 'Before between after']) {
      node.textContent = text;
      const { value: data, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      if (text === 'Before link between product after') {
        assert.equal(data.renderedMessages, 1);
        assert.equal(data.htmlWarnings, undefined);
        assert.match(data.messages[39].html, /Before link between product after/);
      } else {
        assert.equal(data.htmlWarnings.total, 2);
        assert.match(data.messages[39].html, /Before \[Unsupported reference\] between \[Unsupported reference\] after/);
      }
      assert.doesNotMatch(JSON.stringify(data), /PRIVATE_ID|referenceIssues/);
    }
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

function longConversation() {
  const positions = [70, 139, 141, 153, 169, 177, 185];
  const raw = conversation();
  for (let i = 40; i < 185; i++) {
    const id = 'm' + i;
    raw.mapping[id] = { id, parent: raw.current_node, message: textMessage(id, i % 2 ? 'assistant' : 'user', 'Message ' + i) };
    raw.current_node = id;
  }
  return { raw, positions };
}

test('eight single-part markers across seven answers preserve the 185-message branch and exact source links', async () => {
  const { raw, positions } = longConversation();
  const marker = '\uE200PRIVATE_SINGLE\uE201';
  for (const n of positions) {
    const message = raw.mapping['m' + (n - 1)].message;
    message.author.role = 'assistant';
    const text = 'Before ' + marker + (n === 153 ? ' between ' + marker : '') + ' after';
    message.content.parts = [text];
    const record = (urls, alt = '') => ({ type: 'PRIVATE_NEW_TYPE', matched_text: marker, safe_urls: urls, alt });
    let refs = [record([], n === 70 ? null : '')];
    if (n === 139) refs[0].type = 'hidden';
    if (n === 141) refs = [record(['https://example.org/article', 'https://example.org/article'])];
    if (n === 153) refs = [text.lastIndexOf(marker), text.indexOf(marker)].map((start_idx, i) => ({
      ...record(['https://example.org/' + (i ? 'first' : 'second')]), start_idx, end_idx: start_idx + marker.length
    }));
    if (n === 169) refs[0].alt = { text: 'Visible caption' };
    if (n === 177) refs[0].type = 'hidden';
    message.metadata = { content_references: refs };
  }
  const f = fixture(raw);
  try {
    for (const includeLinks of [true, false]) {
      const { value: data, error } = await f.collect({ outputFormat: 'html', includeLinks });
      assert.ifError(error);
      assert.equal(data.messages.length, 185);
      assert.equal(data.htmlWarnings, undefined, JSON.stringify(data.htmlWarnings));
      for (const n of positions) assert.match(data.messages[n - 1].html, /Before .* after/s);
      const html = f.w.ChatArchiveRenderers.html(data, { includeLinks });
      assert.doesNotMatch(html, /PRIVATE_|Unsupported reference|\uE200/);
      const doc = new JSDOM(html).window.document;
      assert.match(doc.querySelector('#message-169').textContent, /Visible caption/);
      const links = [...doc.querySelectorAll('article a')].map(a => a.href);
      assert.deepEqual(links, includeLinks ? ['https://example.org/article', 'https://example.org/first', 'https://example.org/second'] : []);
      if (!includeLinks) assert.doesNotMatch(html, /example\.org/);
    }
    assert.equal(f.requests.length, 4);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('repeated markers use saved order without offsets and exact Unicode positions when available', async () => {
  const raw = conversation(), token = '\uE200PRIVATE_CONTROL\uE201';
  const answer = raw.mapping.m1.message;
  const code = String.fromCharCode(96) + token + String.fromCharCode(96);
  const text = '🧭 Before ' + code + ' here ' + token + '\n\n🙂 End ' + token;
  answer.content.parts = [text];
  const row = alt => ({ type: 'PRIVATE_NEW_TYPE', matched_text: token, safe_urls: [], alt });
  const at = (alt, offset) => {
    const start_idx = Array.from(text.slice(0, offset)).length;
    return { ...row(alt), start_idx, end_idx: start_idx + token.length };
  };
  const f = fixture(raw);
  try {
    for (const refs of [
      [row('One'), row('Two')],
      [at('Two', text.lastIndexOf(token)), at('BAD_CODE_LABEL', text.indexOf(token)), at('One', text.indexOf(token, text.indexOf(token) + 1))]
    ]) {
      answer.metadata = { content_references: refs };
      const { value, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      assert.equal(value.htmlWarnings, undefined);
      assert.match(value.messages[1].html, /Before .*<code>.*<\/code> here One.*End Two/s);
      assert.doesNotMatch(value.messages[1].html, /BAD_CODE_LABEL/);
    }
    answer.metadata.content_references = [row('One'), row('Two'), row('Three')];
    const { value } = await f.collect({ outputFormat: 'html' });
    assert.equal(value.htmlWarnings.total, 2);
    assert.equal(value.htmlWarnings.examples[0].references[0].ambiguous, true);
    assert.doesNotMatch(value.messages[1].html, /One|Two|Three/);
    assert.equal(f.requests.length, 6);
  } finally { f.close(); }
});

test('single-part references with unsafe links, opaque content or no matches keep warnings and never load resources', async () => {
  const raw = conversation(), token = '\uE200PRIVATE_MARKER\uE201';
  const answer = raw.mapping.m1.message;
  const row = { type: 'PRIVATE_NEW_TYPE', matched_text: token, safe_urls: [], alt: null };
  const f = fixture(raw);
  try {
    for (const [text, refs] of [
      [token, [row]],
      ['Before ' + token + ' after', [{ ...row, safe_urls: ['javascript:PRIVATE', 'https://user:password@example.org/', 'data:text/plain,PRIVATE'] }]],
      ['Before ' + token + ' after', [{ ...row, PRIVATE_FIELD: { payload: 'PRIVATE' } }]],
      ['Before ' + token + ' after', []],
      ['Before ' + token + ' after', [{ ...row, alt: { data: 'PRIVATE' } }]]
    ]) {
      answer.content.parts = [text];
      answer.metadata = { content_references: refs };
      const { value: data, error } = await f.collect({ outputFormat: 'html' });
      assert.ifError(error);
      assert.equal(data.htmlWarnings.total, 1);
      assert.equal(data.messages.length, 40);
      assert.match(data.messages[1].html, /Unsupported reference/);
      assert.doesNotMatch(JSON.stringify(data), /PRIVATE|password|example\.org|javascript:/);
    }
    assert.equal(f.requests.length, 10);
  } finally { f.close(); }
});

test('eight unresolved references on seven messages keep their global positions and disclose only structure', async () => {
  const { raw, positions } = longConversation();
  const token = '\uE200entity\uE202PRIVATE_ID\uE201';
  for (const position of positions) {
    const message = raw.mapping['m' + (position - 1)].message;
    message.content.parts = ['Start ' + token + (position === 153 ? ' and \uE200PRIVATE_KIND\uE202PRIVATE_TOKEN\uE201' : '') + ' end'];
    message.metadata = { content_references: [{ type: 'PRIVATE_TYPE', matched_text: token, url: 'https://private.invalid', items: [{ title: 'PRIVATE_TITLE' }] }] };
  }
  const f = fixture(raw);
  try {
    const { value: data, error } = await f.collect({ outputFormat: 'html' });
    assert.ifError(error);
    assert.equal(data.messages.length, 185);
    assert.equal(data.htmlWarnings.total, 8);
    assert.equal(data.htmlWarnings.messages, 7);
    assert.deepEqual(Array.from(data.htmlWarnings.examples, e => e.messagePosition), positions);
    const example = data.htmlWarnings.examples[3];
    assert.equal(example.codes.RICH_REFERENCE, 2);
    assert.deepEqual(Array.from(example.references, r => [r.context, r.marker, r.type, r.matches]),
      [['user', 'entity', 'other', 1], ['user', 'other', 'unset', 0]]);
    assert.doesNotMatch(JSON.stringify(data.htmlWarnings), /PRIVATE|private\.invalid|https:|Start |m152/);
    const render = (value, options = {}) => new JSDOM(f.w.ChatArchiveRenderers.html(value, options)).window.document;
    const doc = render(data);
    assert.equal(doc.querySelectorAll('article .export-number').length, 185);
    assert.deepEqual([...doc.querySelectorAll('.export-warning a')].map(a => a.hash), positions.map(n => '#message-' + n));
    assert.equal(doc.querySelector('.export-warning a[href="#message-153"]').textContent, '#153 ×2');
    assert.equal(doc.querySelector('#message-153 .export-back').hash, '#export-warnings');
    assert.equal(doc.querySelector('#message-153 .export-number').textContent, '#153');
    assert.match(doc.querySelector('#message-153 .message').textContent, /Start .*Unsupported reference.* and .*Unsupported reference.* end/);
    const part = { ...data, messages: data.messages.slice(138), exportPart: { index: 2, total: 2, first: 139, last: 185, messages: 185 } };
    const later = render(part);
    assert.equal(later.querySelector('article').id, 'message-139');
    assert.equal(later.querySelectorAll('.export-warning a').length, 6);
    assert.equal(later.querySelector('article:last-child').id, 'message-185');
    assert.equal(render(part, { outputFormat: 'pdf' }).querySelector('.export-number'), null);
    assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('HTML warnings remain copyable after saving without exposing source content', async () => {
  for (const clipboardAvailable of [true, false]) {
    const raw = conversation(); raw.mapping.m1.message.content.parts = ['PRIVATE_TEXT \uE200entity\uE202PRIVATE_ID\uE201'];
    const f = fixture(raw); try {
      let copied;
      if (clipboardAvailable) Object.defineProperty(f.w.navigator, 'clipboard', { value: { writeText: async value => { copied = value; } } });
      await f.w.receive({ type: 'BEGIN_EXPORT', job: { format: 'html', filename: 'fixture.html', options: { includeActivity: true } } });
      await f.clock.tickAsync(100);
      const status = (await f.w.receive({ type: 'PING' })).exportStatus;
      assert.equal(status.state, 'done'); assert.match(status.label, /1 warning/);
      const details = f.w.document.querySelector('.chat-archive-source-diagnostic'); assert.ok(details);
      const reportText = details.querySelector('pre').textContent;
      assert.equal(JSON.parse(reportText).examples[0].codes.RICH_REFERENCE, 1);
      assert.doesNotMatch(reportText, /PRIVATE|https:/);
      assert.equal(copied, undefined);
      details.open = true; details.querySelector('button').click(); await f.clock.tickAsync(0);
      if (clipboardAvailable) { assert.equal(copied, reportText); assert.match(details.querySelector('button').textContent, /Copied/); }
      else { assert.equal(f.w.getSelection().toString(), reportText); assert.match(details.querySelector('button').textContent, /Ctrl\+C/); }
      assert.equal(f.scrollWrites, 0);
      const output = f.sent.find(request => request.type === 'EXPORT_READY').data;
      assert.equal(output.messages.length, 40);
      assert.match(output.messages[1].html, /PRIVATE_TEXT \[Unsupported reference\]/);
      assert.doesNotMatch(JSON.stringify(output), /PRIVATE_ID/);
      assert.equal(f.sent.some(request => request.type === 'EXPORT_PARTS_START'), false);
      assert.equal(f.requests.length, 2);
      await f.clock.tickAsync(status.finishedAt + 5000 - f.w.Date.now());
      assert.equal(f.w.document.querySelector('.chat-archive-progress'), null);
      assert.equal(JSON.stringify((await f.w.receive({ type: 'PING' })).exportStatus.sourceDiagnostic), JSON.stringify(status.sourceDiagnostic));
    } finally { f.close(); }
  }
});

test('missing citation destinations in saved activity and answers preserve text in all five formats without scrolling', async () => {
  for (const outputFormat of ['txt', 'md', 'html', 'pdf', 'json']) {
    const raw = conversation();
    raw.mapping.working.message.content.parts = ['Working before \uE200cite\uE202PRIVATE_WORKING_REF\uE201 after.'];
    raw.mapping.m1.message.content.parts = ['Answer before \uE200cite\uE202PRIVATE_ANSWER_REF\uE201 after.\n\n`\uE200cite\uE202CODE_LITERAL\uE201`'];
    const f = fixture(raw); try {
      const { value, error } = await f.collect({ outputFormat, includeActivity: true });
      assert.ifError(error); assert.equal(value.messages.length, 40); assert.equal(value.unavailableCitations, 2);
      const answer = value.messages[1], field = ['html', 'pdf', 'json'].includes(outputFormat) ? 'html' : outputFormat === 'md' ? 'markdown' : 'text';
      assert.match(answer[field], /Answer before \[Source link unavailable\] after/);
      assert.match(answer[field], /CODE_LITERAL/);
      assert.match(answer.activities[1][field], /Working before \[Source link unavailable\] after/);
      assert.doesNotMatch(JSON.stringify(value), /PRIVATE_WORKING_REF|PRIVATE_ANSWER_REF/);
      assert.equal(f.scrollWrites, 0); assert.equal(f.requests.length, 2);
    } finally { f.close(); }
  }
});

test('an unresolved image can be excluded without losing the rest of an unmounted card', async () => {
  const raw = conversation(); raw.mapping.m1.message.content.parts = ['<card><AsyncImage query="Unmapped"/><text>Keep the full text</text></card>'];
  const f = fixture(raw); try {
    const { value, error } = await f.collect({ outputFormat: 'html', includeAssistantImages: false, includeActivity: true });
    assert.ifError(error); assert.equal(value.messages.length, 40); assert.match(value.messages[1].html, /Keep the full text/); assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('an unmounted six-image group exports with saved activity and zero scrolling', async () => {
  const raw = conversation(), marker = '\uE200image_group\uE202{"query":["example"]}\uE201';
  raw.mapping.m1.message.content.parts = [`Before\n\n${marker}\n\nAfter`];
  raw.mapping.m1.message.metadata = { content_references: [{ type: 'image_group', matched_text: marker,
    images: Array.from({ length: 6 }, (_, index) => ({ image_result: { content_url: `https://images.example.com/${index}.png`, title: `Image ${index}` } })) }] };
  const f = fixture(raw);
  try {
    const png = fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png'));
    f.w.URL.createObjectURL = () => 'blob:fixture'; f.w.URL.revokeObjectURL = () => {}; f.w.Image = class { async decode() {} };
    const originalFetch = f.w.fetch, imageCalls = [];
    f.w.fetch = async (url, init) => {
      if (!url.startsWith('https://images.example.com/')) return originalFetch(url, init);
      imageCalls.push(url); return new Response(png, { headers: { 'content-type': 'image/png' } });
    };
    const { value, error } = await f.collect({ outputFormat: 'html', includeActivity: true });
    assert.ifError(error); assert.equal(value.messages.length, 40); assert.equal(value.embeddedImages, 6);
    assert.equal(value.messages[1].activities.length, 2); assert.equal(imageCalls.length, 6);
    assert.equal(f.scrollWrites, 0); assert.equal(f.requests.length, 2);
    const doc = new JSDOM(value.messages[1].html).window.document;
    assert.equal(doc.images.length, 6); assert.match(doc.body.textContent, /Before[\s\S]*After/);
    for (const img of doc.images) assert.deepEqual(Buffer.from(img.src.split(',')[1], 'base64'), png);
  } finally { f.close(); }
});

test('a persistent HTTP failure omits only the broken HTML image after retries', async () => {
  const raw = conversation(); raw.mapping.m1.message.content.parts = ['Ready ![one](https://images.example.com/ready.png)'];
  raw.mapping.m3.message.content.parts = ['Unfinished ![two](https://images.example.com/broken.png)'];
  const f = fixture(raw);
  try {
    const png = fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png'));
    f.w.URL.createObjectURL = () => 'blob:fixture'; f.w.URL.revokeObjectURL = () => {}; f.w.Image = class { async decode() {} };
    const originalFetch = f.w.fetch; const images = [];
    f.w.fetch = async (url, init) => {
      if (!url.startsWith('https://images.example.com/')) return originalFetch(url, init);
      images.push(url); return url.endsWith('/broken.png') ? new Response('PRIVATE_SERVER_ERROR', { status: 503 }) : new Response(png);
    };
    await f.w.receive({ type: 'BEGIN_EXPORT', job: { format: 'html', filename: 'prefix.html', options: { includeActivity: true } } });
    await f.clock.tickAsync(100);
    assert.equal((await f.w.receive({ type: 'PING' })).exportStatus.state, 'running');
    assert.equal(f.sent.some(request => request.type === 'EXPORT_READY'), false);
    await f.clock.tickAsync(2100);
    const status = (await f.w.receive({ type: 'PING' })).exportStatus;
    assert.equal(status.state, 'done'); assert.equal(status.processed, 40); assert.equal(status.mediaDiagnostic.download.httpStatus, 503);
    assert.equal(status.mediaDiagnostic.attempts, 3);
    const data = f.sent.find(request => request.type === 'EXPORT_READY').data;
    assert.equal(data.messages.length, 40); assert.equal(data.messages[1].activities.length, 2);
    assert.equal(data.partialExport, undefined); assert.equal(data.embeddedImages, 1);
    assert.match(data.messages[3].html, /Unfinished .*Image unavailable/);
    assert.match(data.messages.at(-1).html, /Message 39/);
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE_SERVER_ERROR|export-image-placeholder|broken.png/);
    assert.equal(images.length, 4); assert.equal(images.filter(url => url.endsWith('/ready.png')).length, 1); assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('missing preview access skips only restricted images and retains a working repair action', async () => {
  const raw = conversation(); raw.mapping.m1.message.content.parts = ['![First](https://images.example.com/ready.png)'];
  raw.mapping.m3.message.content.parts = ['![Preview](https://images.openai.com/static-rsc-4/synthetic)'];
  const f = fixture(raw);
  try {
    const png = fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png'));
    f.w.URL.createObjectURL = () => 'blob:fixture'; f.w.URL.revokeObjectURL = () => {}; f.w.Image = class { async decode() {} };
    let granted = false, imageRequests = 0;
    f.w.browser.runtime.sendMessage = async request => {
      f.sent.push(request);
      if (request.type === 'IMAGE_ACCESS_CHECK') return { ok: true, granted };
      if (request.type === 'PAGE_IMAGE_READ') return { ok: true, image: { src: `data:image/png;base64,${png.toString('base64')}`, type: 'image/png', width: 320, height: 180 } };
      return { ok: true };
    };
    const originalFetch = f.w.fetch;
    f.w.fetch = async (url, init) => {
      if (url.startsWith('https://images.example.com/')) { imageRequests++; return new Response(png); }
      return originalFetch(url, init);
    };
    const job = { format: 'html', filename: 'fixture.html', options: {} };
    await f.w.receive({ type: 'BEGIN_EXPORT', job }); await f.clock.tickAsync(100);
    const status = (await f.w.receive({ type: 'PING' })).exportStatus;
    assert.equal(status.state, 'done'); assert.equal(status.processed, 40); assert.equal(status.mediaDiagnostic.phase, 'permission');
    assert.equal(status.mediaDiagnostic.image, 2); assert.equal(status.mediaDiagnostic.messagePosition, 4);
    assert.equal(status.canSaveCollected, undefined); assert.match(status.label, /1 warning/);
    const first = f.sent.find(r => r.type === 'EXPORT_READY').data;
    assert.equal(first.embeddedImages, 1); assert.match(first.messages[3].html, /Image unavailable/);
    assert.equal(imageRequests, 1); assert.equal(f.sent.some(r => r.type === 'PAGE_IMAGE_READ'), false);
    f.w.document.querySelector('.chat-archive-image-access').click(); await f.clock.tickAsync(0);
    assert.equal(f.sent.filter(r => r.type === 'IMAGE_ACCESS_OPEN').length, 1);
    await f.clock.tickAsync(5100);
    assert.equal((await f.w.receive({ type: 'PING' })).exportStatus.mediaDiagnostic.download.code, 'IMAGE_PERMISSION_REQUIRED');
    granted = true; f.sent.length = 0;
    await f.w.receive({ type: 'BEGIN_EXPORT', job }); await f.clock.tickAsync(100);
    assert.equal((await f.w.receive({ type: 'PING' })).exportStatus.state, 'done');
    const data = f.sent.find(r => r.type === 'EXPORT_READY').data;
    assert.equal(data.messages.length, 40); assert.equal(data.embeddedImages, 2); assert.equal(imageRequests, 2);
    assert.equal(data.htmlWarnings, undefined);
    assert.equal(f.sent.filter(r => r.type === 'PAGE_IMAGE_READ').length, 1); assert.equal(f.scrollWrites, 0);
  } finally { f.close(); }
});

test('generated tool images and a statically rendered card no longer require DOM grouping', () => {
  const raw = conversation(); raw.mapping.image = { id: 'image', parent: 'm1', message: textMessage('image', 'tool', '', { channel: 'final', content: { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'file-service://fixture-image' }] } }) }; raw.mapping.m2.parent = 'image';
  const f = fixture(raw); try {
    const data = f.w.ChatArchiveApi.normalize(raw, URL, { outputFormat: 'html', includeActivity: true });
    assert.equal(data.messages.length, 41); assert.equal(data.messages[2].id, 'image'); assert.equal(data.messages[2].media[0].source.pointer, 'file-service://fixture-image');
    assert.equal(data.componentMessages, 1); assert.equal(data.messages[1].activities.length, 2);
  } finally { f.close(); }
});

// Production content scripts in an isolated Firefox profile, using local data.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '..'), read = file => fs.readFileSync(path.join(root, file), 'utf8');
(async () => {
  const out = path.resolve(process.argv[2] || 'release/0.5.8/static-card-qa'); fs.mkdirSync(out, { recursive: true });
  const imageGroup = process.argv.includes('--image-group');
  const groupMarker = '\uE200image_group\uE202{"query":["Synthetic gallery"]}\uE201';
  const run = fs.mkdtempSync(path.join(out, 'run-')), profile = path.join(run, 'profile'), extension = path.join(run, 'extension');
  fs.mkdirSync(profile); fs.mkdirSync(extension);
  const id = '12345678-1234-1234-1234-123456789abc', raw = { conversation_id: id, title: 'Direct cards and activity', current_node: 'root', mapping: { root: { id: 'root', parent: null, message: null } } };
  const add = (message) => { raw.mapping[message.id] = { id: message.id, parent: raw.current_node, message }; raw.current_node = message.id; };
  for (let i = 0; i < 40; i++) {
    if (i === 1) {
      add({ id: 'thinking', author: { role: 'assistant' }, status: 'finished_successfully', channel: 'analysis', content: { content_type: 'thoughts', thoughts: [{ summary: 'Comparing plans', content: 'Checking the included data and monthly price.' }] } });
      add({ id: 'working', author: { role: 'assistant' }, status: 'finished_successfully', channel: 'commentary', content: { content_type: 'text', parts: ['Reviewing the saved source.'] } });
    }
    add({ id: `m${i}`, author: { role: i % 2 ? 'assistant' : 'user' }, status: 'finished_successfully', content: { content_type: 'text', parts: [i === 1 ? read('tests/fixtures/static-card.txt') + '\n\n<row><AsyncImage query="Synthetic preview" maxWidth="136px"/><box flex={1}>Saved image and text.</box></row>' : `Message ${i}`] } });
  }
  if (imageGroup) raw.mapping.m1.message.content.parts[0] += `\n\nGallery before\n\n${groupMarker}\n\nGallery after`;
  const recovery = { ...raw, mapping: { ...raw.mapping } };
  const broken = structuredClone(raw.mapping.m1);
  broken.message.content.parts = ['Start <card><text>Visible</text><AsyncImage query="UNRESOLVED_QUERY"/><text>End</text></card>',
    'Before \uE200unknown\uE202UNSUPPORTED_TOKEN\uE201 after'];
  recovery.mapping.m1 = broken;
  // An older answer retained a streaming status despite many subsequent turns.
  recovery.mapping.m3 = structuredClone(raw.mapping.m3);
  recovery.mapping.m3.message.status = 'in_progress';
  recovery.mapping.emptyStatus = { id: 'emptyStatus', parent: 'm11', message: { id: 'emptyStatus', author: { role: 'assistant' },
    status: 'in_progress', content: { content_type: 'text', parts: [''] } } };
  recovery.mapping.m12 = { ...raw.mapping.m12, parent: 'emptyStatus' };
  recovery.mapping.question = { id: 'question', parent: 'm13', message: { id: 'question', author: { role: 'user' },
    status: 'finished_successfully', content: { content_type: 'text', parts: ['Question without a saved reply'] } } };
  recovery.mapping.emptyReply = { id: 'emptyReply', parent: 'question', message: { ...recovery.mapping.emptyStatus.message, id: 'emptyReply' } };
  recovery.mapping.m14 = { ...raw.mapping.m14, parent: 'emptyReply' };
  recovery.mapping.m15 = structuredClone(raw.mapping.m15);
  recovery.mapping.m15.message.content.parts = ['<card gap=2><row align=center wrap=wrap><icon name="watch" size="lg"/>' +
    '<icon name="arrow-right"/><icon name="telescope-mount"/><text color="future" weight=bold>Visible label</text></row></card>'];
  for (const key of ['m5', 'm7', 'm39']) recovery.mapping[key] = structuredClone(raw.mapping[key]);
  recovery.mapping.m5.message.content.parts = ['Message 5 \uE200entity\uE202["book","A & B","PRIVATE_ENTITY"]\uE201'];
  recovery.mapping.m7.message.content.parts = ['Message 7 \uE200filecite\uE202turn2file3\uE201'];
  recovery.mapping.m7.message.metadata = { content_references: [
    { type: 'file', file_name: 'Reference.pdf', refs: [{ turn_index: 2, ref_type: 'file', ref_index: 3 }] }
  ] };
  // The mounted answer has a visible value for a marker unknown to the API reader.
  recovery.mapping.m39.message.content.parts = ['Message \uE200unknown\uE202PRIVATE_INLINE\uE201'];
  const single = '\uE200PRIVATE_SINGLE\uE201';
  const record = { type: 'PRIVATE_FORMAT', matched_text: single, safe_urls: [], alt: null };
  for (const key of ['m9', 'm11']) recovery.mapping[key] = structuredClone(raw.mapping[key]);
  recovery.mapping.m9.message.content.parts = ['First ' + single + ' then ' + single + ' end'];
  recovery.mapping.m9.message.metadata = { content_references: ['one', 'two'].map(n => ({ ...record, safe_urls: ['https://example.org/' + n] })) };
  recovery.mapping.m11.message.content.parts = ['Left' + single + 'Right'];
  recovery.mapping.m11.message.metadata = { content_references: [record] };
  // 23 turns, four different image references, one expired link. Keep all
  // network and response delays local and independent of real ChatGPT data.
  const timing = structuredClone(raw);
  timing.mapping.m17.parent = 'root';
  for (const [index, n] of [18, 23, 30, 36].entries()) {
    timing.mapping['m' + n].message.content = { content_type: 'multimodal_text',
      parts: ['Message ' + n, { content_type: 'image_asset_pointer', asset_pointer: 'sediment://sample' + (index + 1) }] };
  }
  const mixed = structuredClone(raw);
  mixed.current_node = 'm3';
  for (const key of ['m1', 'm3']) mixed.mapping[key].message.content.parts = ['<card><AsyncImage query="unavailable"/></card>'];
  const imageAttempts = [0, 0, 0, 0], completions = [];
  let conversation = raw;
  const requests = [], bytes = fs.readFileSync(path.join(__dirname, 'fixtures/api-color-fixture.png'));
  let finish; const finished = new Promise(resolve => { finish = resolve; });
  const server = http.createServer((req, res) => {
    if (req.url === '/recovery') { conversation = recovery; res.end('ok'); return; }
    if (req.url === '/mixed') { conversation = mixed; res.end('ok'); return; }
    if (req.url === '/timing') { conversation = timing; res.end('ok'); return; }
    if (req.url === '/report') { let body = ''; req.on('data', data => { body += data; }); req.on('end', () => { finish(JSON.parse(body)); res.end('ok'); }); return; }
    if (req.url.startsWith('/c/')) { res.setHeader('Content-Type', 'text/html'); res.setHeader('Set-Cookie', 'fixture_session=local; Path=/'); res.end('<!doctype html><title>Local test</title><main style="height:400px;overflow:auto"><div style="height:20000px"></div><div data-chatgpt-selection-message-id="m39">Message 39</div></main>'); return; }
    requests.push({ path: req.url, method: req.method, authorized: req.headers.authorization === 'Bearer SYNTHETIC_TOKEN' });
    res.setHeader('Content-Type', 'application/json');
    const reference = req.url.match(/\/attachment\/sample([1-4])\/download$/);
    const download = req.url.match(/^\/backend-api\/sample([1-4])\.png\?v=(\d+)$/);
    if (reference) {
      const n = Number(reference[1]), attempt = ++imageAttempts[n - 1];
      setTimeout(() => res.end(JSON.stringify({ download_url: origin + '/backend-api/sample' + n + '.png?v=' + attempt })), 100);
    } else if (download) {
      const n = Number(download[1]);
      setTimeout(() => {
        if (n === 3 && download[2] === '1') { res.writeHead(403); res.end('{}'); return; }
        completions.push(n);
        res.setHeader('Content-Type', 'image/png');
        res.end(bytes);
      }, n === 4 ? 1200 : 1000);
    } else if (req.url === '/api/auth/session') res.end(JSON.stringify({ accessToken: 'SYNTHETIC_TOKEN' }));
    else if (req.url === `/backend-api/conversation/${id}`) res.end(JSON.stringify(conversation));
    else if (req.url === '/backend-api/fixture.png' || /^\/backend-api\/fixture\.png\?image=\d$/.test(req.url)) { res.setHeader('Content-Type', 'image/png'); res.end(bytes); }
    else { res.writeHead(404); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  recovery.mapping.m17 = structuredClone(raw.mapping.m17);
  recovery.mapping.m17.message.content.parts = ['<box><NewLayout><text>Gallery start</text><br/>Gallery end</NewLayout>' +
    '<AsyncImageGroup refs={["turn2image9","turn2image6"]} aspectRatio="4:3"/><AsyncImage query="Sample query" aspectRatio="1:1"/></box>'];
  recovery.mapping.m17.message.metadata = { content_references: [{ type: 'image_group', images: [6, 9].map(i =>
    ({ ref_id: 'turn2image' + i, image_result: { content_url: origin + '/backend-api/fixture.png?image=' + i } })) }],
    model_dil_v2: { appData: { opGenui: { componentResults: { sample: {
      componentName: 'AsyncImage', state: { images: [{ image_search_query: 'Sample query', content_url: origin + '/backend-api/fixture.png?image=7' }] }
    } } } } } };
  recovery.mapping.m27 = structuredClone(raw.mapping.m27);
  recovery.mapping.m27.message.content.parts = ['<box>Before chart<FutureGraph data="PRIVATE_GRAPH"/>After chart</box>'];
  recovery.mapping.m29 = structuredClone(raw.mapping.m29);
  recovery.mapping.m29.message.content.parts = ['Before tiles<AsyncImageGroup refs={["tile1","tile2"]}/>After tiles'];
  recovery.mapping.m19 = structuredClone(raw.mapping.m19);
  recovery.mapping.m19.message.content.parts = ['<box>Before <UnknownLeaf/> after</box>'];
  recovery.mapping.m19.message.metadata = { model_dil_v2: { fallbackMarkdown: 'Before **verified alternate** after' } };
  // Reproduce the reported distribution without private message text: six
  // unknown leaves and galleries with 2+2 and 2+7 conflicting/missing IDs.
  for (const key of ['m21','m23','m25']) recovery.mapping[key] = structuredClone(raw.mapping[key]);
  recovery.mapping.m21.message.content.parts = ['<card>[Six](https://example.org/saved) ' +
    '<Future.Widget internal="PRIVATE_LAYOUT"/>'.repeat(6) + ' End</card>'];
  recovery.mapping.m21.message.metadata = { model_dil_v2: { fallbackMarkdown: 'Six restored together End' } };
  for (const [key, size] of [['m23',4], ['m25',9]]) {
    const msg = recovery.mapping[key].message;
    const refs = Array.from({length:size}, (_,i) => 'turn5image'+i);
    const image = n => origin + '/backend-api/fixture.png?image=' + (n % 6);
    msg.content.parts = ['Gallery ' + size + ' <AsyncImageGroup refs={' + JSON.stringify(refs) + '}/> End'];
    msg.metadata = { content_references: [{ type: 'image_group', images: [0,1].flatMap(i => [i,i+2].map(n =>
        ({ ref_id: refs[i], image_result: { content_url: image(n) } }))) }],
      model_dil_v2: { fallbackMarkdown: 'Gallery ' + size + ' ' + refs.map((ref,i) =>
        '![restored-' + size + '-' + i + '](' + image(i) + ')').join(' ') + ' End' } };
  }
  raw.mapping.m1.message.metadata = { content_references: [{ type: 'image_v2', query: 'Synthetic preview', images: [{ content_url: `${origin}/backend-api/fixture.png` }] }] };
  if (imageGroup) raw.mapping.m1.message.metadata.content_references.push({ type: 'image_group', matched_text: groupMarker, safe_urls: [], alt: '',
    images: Array.from({ length: 6 }, (_, index) => ({ image_search_query: 'Synthetic gallery', image_result: { content_url: `${origin}/backend-api/fixture.png?image=${index}`, title: `Gallery image ${index}` } })) });
  for (const name of ['content', 'shared', 'print', 'popup', 'icons', 'archive', 'background.js']) fs.cpSync(path.join(root, name), path.join(extension, name), { recursive: true });
  fs.writeFileSync(path.join(extension, 'content/chatgpt-api.js'), read('content/chatgpt-api.js').replaceAll('https://chatgpt.com', origin));
  fs.writeFileSync(path.join(extension, 'content/content.js'), read('content/content.js').replace('browser.runtime.onMessage.addListener(request => {', 'window.fixtureCollect=collectComplete;\n  browser.runtime.onMessage.addListener(request => {'));
  const manifest = JSON.parse(read('manifest.json')); manifest.name = 'Local direct-card test'; manifest.host_permissions = ['http://127.0.0.1/*'];
  manifest.content_scripts[0].matches = ['http://127.0.0.1/*']; manifest.content_scripts[0].js = manifest.content_scripts[0].js.filter(file => !['content/panel.js', 'content/history.js'].includes(file));
  manifest.content_scripts[0].js.push('shared/renderers.js', 'runner.js'); manifest.browser_specific_settings.gecko.id = 'local-static-card@example.test';
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(extension, 'runner.js'), `(async()=>{try{
    const host=document.querySelector('main');host.scrollTop=host.scrollHeight;const initial=host.scrollTop;
    let scrollWrites=0;const prop=Object.getOwnPropertyDescriptor(Element.prototype,'scrollTop');
    Object.defineProperty(Element.prototype,'scrollTop',{get(){return prop.get.call(this)},set(v){scrollWrites++;prop.set.call(this,v)},configurable:true});window.scrollTo=()=>{scrollWrites++};
    const results=[];let html;
    for(const outputFormat of ['txt','md','json','html','pdf']){
      const data=await fixtureCollect({outputFormat,includeActivity:true,includeLinks:true});
      results.push({format:outputFormat,count:data.messages.length,method:data.collectionMethod,ids:data.messages.map(m=>m.id),activities:data.messages[1].activities.map(a=>a.title),images:data.embeddedImages||0,scrollWrites,positionUnchanged:host.scrollTop===initial,tokenLeaked:JSON.stringify(data).includes('SYNTHETIC_TOKEN')});
      if(outputFormat==='html')html=ChatArchiveRenderers.html({...data,messages:data.messages.slice(0,2)},{includeActivity:true,compactPagination:true});
    }
    await fetch('/recovery');
    const earlier=document.createElement('div');
    earlier.setAttribute('data-chatgpt-selection-message-id','m3');
    earlier.textContent='Message 3 continued in the verified answer.';
    const blank=document.createElement('div');
    blank.setAttribute('data-chatgpt-selection-message-id','emptyStatus');
    const visual=document.createElement('div');
    visual.setAttribute('data-chatgpt-selection-message-id','m27');
    visual.innerHTML='<div data-d-component="box">Before chart<div data-d-component="future-graph" style="display:flex;width:240px;height:84px;background-color:rgb(21,80,192);color:white"><div style="width:60px;height:84px;background-color:rgb(250,175,43)"></div><strong style="margin:15px">Example</strong><input type="hidden" value="PRIVATE_GRAPH"/></div>After chart</div>';
    const tiles=document.createElement('div');
    tiles.setAttribute('data-chatgpt-selection-message-id','m29');
    tiles.innerHTML='Before tiles<div data-d-component="AsyncImageGroup"><canvas width="91" height="41"></canvas><canvas width="92" height="42"></canvas></div>After tiles';
    tiles.querySelectorAll('canvas').forEach((tile,i)=>{
      const ctx=tile.getContext('2d');ctx.fillStyle=i?'#ec3000':'#008f31';ctx.fillRect(0,0,tile.width,tile.height);
    });
    host.prepend(earlier,blank,visual,tiles);
    if(visual.getBoundingClientRect().bottom>host.getBoundingClientRect().top) throw Error('Snapshot must be offscreen');
    const recovered=await fixtureCollect({outputFormat:'html',includeActivity:true,includeLinks:true});
    const recoveryHtml=ChatArchiveRenderers.html(recovered,{includeActivity:true});
    earlier.remove();blank.remove();visual.remove();tiles.remove();
    await fetch('/timing');
    const start=performance.now();
    const timed=await fixtureCollect({outputFormat:'html'});
    const timedHtml=ChatArchiveRenderers.html(timed,{});
    const timing={ms:Math.round(performance.now()-start),messages:timed.messages.length,images:timed.embeddedImages,
      embedded:new DOMParser().parseFromString(timedHtml,'text/html').querySelectorAll('article img[src^="data:"]').length};
    await fetch('/mixed');
    host.innerHTML=${JSON.stringify(read('tests/fixtures/mounted-cards.html'))};
    const cards=await fixtureCollect({outputFormat:'html',waitForImages:true,includeActivity:true});
    const mixedHtml=ChatArchiveRenderers.html(cards,{includeActivity:true});
    const matching={mounted:ChatArchiveExtractor.nodes().length,messages:cards.messages.length,rendered:cards.renderedMessages,scrollWrites};
    await fetch('/report',{method:'POST',body:JSON.stringify({results,html,recoveryHtml,warningCount:recovered.htmlWarnings?.total,renderedAnswers:recovered.renderedMessages,earlierSnapshots:recovered.responseNotes,timing,matching,mixedHtml})});
  }catch(error){await fetch('/report',{method:'POST',body:JSON.stringify({error:String(error),stack:error.stack})})}})();`);
  const proc = spawn('C:/Program Files/Mozilla Firefox/firefox.exe', ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0'], { windowsHide: true });
  let ws, timer;
  try {
    const address = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(Error('Firefox startup timed out')), 25000); let output = '';
      proc.on('error', error => { clearTimeout(deadline); reject(error); });
      proc.on('exit', code => { clearTimeout(deadline); reject(Error('Firefox startup exit: ' + code)); });
      proc.stderr.on('data', value => { output += value; fs.appendFileSync(path.join(run, 'firefox.log'), value); const match = output.match(/WebDriver BiDi listening on (ws:\/\/\S+)/); if (match) { clearTimeout(deadline); resolve(match[1]); } });
    });
    ws = new WebSocket(address.replace(/\/$/, '') + '/session'); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let seq = 0; const pending = new Map(); ws.onmessage = event => { const message = JSON.parse(event.data); pending.get(message.id)?.(message); };
    const command = (method, params) => new Promise((resolve, reject) => {
      const id = ++seq, deadline = setTimeout(() => { pending.delete(id); reject(Error(method + ' timed out')); }, 25000);
      pending.set(id, message => { clearTimeout(deadline); pending.delete(id); message.type === 'error' ? reject(Error(JSON.stringify(message))) : resolve(message.result); }); ws.send(JSON.stringify({ id, method, params }));
    });
    const session = await command('session.new', { capabilities: { alwaysMatch: {} } });
    await command('webExtension.install', { extensionData: { type: 'path', path: extension } });
    const { context } = await command('browsingContext.create', { type: 'tab' });
    await command('browsingContext.setViewport', { context, viewport: { width: 1100, height: 1000 } });
    await command('browsingContext.navigate', { context, url: `${origin}/c/${id}`, wait: 'complete' });
    const result = await Promise.race([finished, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Fixture timed out')), 40000); })]);
    assert.equal(result.error, undefined, result.stack || result.error);
    for (const item of result.results) {
      assert.equal(item.count, 40); assert.equal(item.method, 'chatgpt-api'); assert.equal(item.scrollWrites, 0); assert.equal(item.positionUnchanged, true); assert.equal(item.tokenLeaked, false);
      assert.deepEqual(item.ids, Array.from({ length: 40 }, (_, i) => `m${i}`)); assert.deepEqual(item.activities, ['Comparing plans', 'Working']);
      assert.equal(item.images, ['html', 'pdf'].includes(item.format) ? imageGroup ? 7 : 1 : 0);
    }
    assert.equal(requests.filter(r => r.path === '/backend-api/fixture.png').length, 2);
    // The recovery export uses all six URLs once. HTML and PDF each use them once with --image-group.
    for (let index = 0; index < 6; index++) assert.equal(requests.filter(r => r.path === `/backend-api/fixture.png?image=${index}`).length, imageGroup ? 3 : 1);
    assert.ok(requests.filter(r => r.path.startsWith('/backend-api/')).every(r => r.authorized && r.method === 'GET'));
    assert.doesNotMatch(result.html, /SYNTHETIC_TOKEN|\{#each|&lt;card|\u0001CAE/);
    assert.deepEqual(result.matching, { mounted: 8, messages: 4, rendered: 2, scrollWrites: 0 });
    assert.match(result.mixedHtml, /Message 0.*Checking.*Exact card 1.*Message 2.*Exact card 3/s);
    assert.doesNotMatch(result.mixedHtml, /PAGE_|Image unavailable|AsyncImage|SYNTHETIC_TOKEN/);
    fs.writeFileSync(path.join(out, 'cards.html'), result.mixedHtml);
    assert.equal(result.timing.messages, 23);
    assert.equal(result.timing.images, 4);
    assert.equal(result.timing.embedded, 4);
    assert.deepEqual(imageAttempts, [1, 1, 2, 1]);
    Object.assign(result.timing, { imageAttempts, completions });
    assert.equal(result.warningCount, 2);
    assert.match(result.recoveryHtml, /Gallery start.*Gallery end.*Before <strong>verified alternate<\/strong> after/s);
    for (const i of [6, 7, 9]) assert.equal(requests.filter(r => r.path === '/backend-api/fixture.png?image=' + i).length, 1);
    assert.equal(result.renderedAnswers, 4);
    assert.ok(/Before chart[^]*?alt="ChatGPT component snapshot"[^]*?After chart/.test(result.recoveryHtml), 'missing inline snapshot: ' +
      result.recoveryHtml.slice(result.recoveryHtml.indexOf('Before chart'), result.recoveryHtml.indexOf('Before chart')+280));
    assert.doesNotMatch(result.recoveryHtml, /PRIVATE_GRAPH/);
    assert.equal(result.earlierSnapshots, 1);
    assert.match(result.recoveryHtml, /Message 5 A &amp; B.*Message 7 \[File: Reference.pdf\]/s);
    assert.doesNotMatch(result.recoveryHtml, /PRIVATE_ENTITY|PRIVATE_INLINE|PRIVATE_SINGLE|PRIVATE_FORMAT|turn2file3/);
    assert.match(result.recoveryHtml, /LeftRight/);
    assert.doesNotMatch(result.recoveryHtml, /No saved content/);
    assert.equal(result.recoveryHtml.match(/No saved reply text/g)?.length, 1);
    assert.match(result.recoveryHtml, /Message 2.*Earlier snapshot.*additional content from the page.*Message 3 continued in the verified answer.*Message 39/s);
    assert.equal(result.recoveryHtml.match(/<article class=/g)?.length, 41);
    assert.match(result.recoveryHtml, /Message 0.*Start.*Visible.*Image unavailable.*End.*Before.*Unsupported reference.*after.*Message 39/s);
    assert.doesNotMatch(result.recoveryHtml, /SYNTHETIC_TOKEN|UNRESOLVED_QUERY|UNSUPPORTED_TOKEN/);
    fs.writeFileSync(path.join(out, 'recovery.html'), result.recoveryHtml);
    fs.writeFileSync(path.join(out, 'export.html'), result.html);
    const print = read('print/print.html').replace('<link rel="stylesheet" href="print.css">', `<style>${read('print/print.css')}</style>`)
      .replace('<script src="print.js"></script>', `<script>window.browser={runtime:{sendMessage:async()=>(${JSON.stringify({ ok: true, content: result.html, compactPagination: true, strictImages: true, filename: 'static-card.pdf' })})}};</script><script>${read('print/print.js')}</script>`);
    fs.writeFileSync(path.join(out, 'print.html'), print);
    const files = ['export', 'print'];
    if (process.argv[3] && !process.argv[3].startsWith('--')) {
      const source = fs.readFileSync(process.argv[3], 'utf8'); const answer = source.split('## ChatGPT')[1]; assert.ok(answer, 'sample has an assistant answer');
      const d = new JSDOM('', { url: `https://chatgpt.com/c/${id}`, runScripts: 'outside-only' });
      try {
        for (const file of ['shared/vendor/markdown-it.js', 'content/components.js', 'content/markdown.js', 'content/chatgpt-api.js', 'shared/renderers.js']) d.window.eval(read(file));
        const sample = { conversation_id: id, title: 'Проверка карточки тарифов', current_node: 'answer', mapping: { answer: { id: 'answer', parent: null, message: { id: 'answer', author: { role: 'assistant' }, status: 'finished_successfully', content: { content_type: 'text', parts: [answer] } } } } };
        const data = d.window.ChatArchiveApi.normalize(sample, `https://chatgpt.com/c/${id}`, { outputFormat: 'html' });
        fs.writeFileSync(path.join(out, 'sample.html'), d.window.ChatArchiveRenderers.html(data, { compactPagination: true })); files.push('sample');
      } finally { d.window.close(); }
    }
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    const evaluate = async expression => { const result = await command('script.evaluate', { target: { context }, expression, awaitPromise: true }); if (result.type === 'exception') throw Error(JSON.stringify(result)); return result.result.value; };
    const geometry = [];
    for (const name of files) {
      await command('browsingContext.navigate', { context, url: pathToFileURL(path.join(out, `${name}.html`)).href + (name === 'print' ? '?id=fixture' : ''), wait: 'complete' });
      await evaluate('(async()=>{for(let i=0;!document.querySelector("[data-d-component]")&&i<50;i++)await new Promise(r=>setTimeout(r,20));await Promise.all([...document.images].map(i=>i.decode()));return true})()');
      if (imageGroup) {
        const all = JSON.parse(await evaluate('JSON.stringify([...document.images].map(image=>({src:image.src,alt:image.alt,icon:image.hasAttribute("data-export-icon"),loaded:image.complete&&image.naturalWidth>0})))'));
        assert.ok(all.every(image => image.loaded));
        const icons = all.filter(image => image.icon);
        assert.equal(icons.length, 2);
        assert.ok(icons.every(image => image.alt === 'copy' && image.src.startsWith('data:image/svg+xml;')));
        const images = all.filter(image => !image.icon);
        assert.equal(images.length, 7);
        assert.deepEqual(images.slice(1).map(image => image.alt), Array.from({ length: 6 }, (_, i) => `Gallery image ${i}`));
        for (const image of images) assert.deepEqual(Buffer.from(image.src.split(',')[1], 'base64'), bytes);
      }
      const values = JSON.parse(await evaluate(`JSON.stringify([...document.querySelectorAll('[data-d-component="box"]')].filter(el=>el.style.backgroundColor==='rgb(22, 163, 74)').map(el=>({ratio:el.getBoundingClientRect().width/el.parentElement.getBoundingClientRect().width,height:el.getBoundingClientRect().height,track:el.parentElement.getBoundingClientRect().height})))`));
      assert.equal(values.length, 4); values.forEach((value, i) => { assert.ok(Math.abs(value.ratio - [.1, .3, .5, 1][i]) < .001, `${name} bar ${i}`); assert.equal(value.height, 12); assert.equal(value.track, 12); });
      assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'), true);
      if (name === 'print') assert.equal(await evaluate('document.querySelector("#printButton").disabled'), false);
      geometry.push({ page: name, values });
      const shot = await command('browsingContext.captureScreenshot', { context }); fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(shot.data, 'base64'));
      const pdf = await command('browsingContext.print', { context, background: false }); fs.writeFileSync(path.join(out, `${name}.pdf`), Buffer.from(pdf.data, 'base64'));
    }
    await command('browsingContext.setViewport', { context, viewport: { width: 390, height: 844 } });
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'), true);
    const mobile = await command('browsingContext.captureScreenshot', { context }); fs.writeFileSync(path.join(out, 'mobile.png'), Buffer.from(mobile.data, 'base64'));
    await command('browsingContext.navigate', { context, url: pathToFileURL(path.join(out, 'recovery.html')).href, wait: 'complete' });
    assert.equal(await evaluate('document.querySelectorAll("article").length'), 41);
    assert.equal(await evaluate('document.querySelectorAll("article .export-unavailable").length'), 2);
    assert.equal(await evaluate('document.querySelectorAll("[data-export-icon]").length'), 3);
    assert.equal(await evaluate('[...document.querySelectorAll("#message-19 img")].filter(i=>i.src.startsWith("data:image/")&&i.naturalWidth>0).length'), 3);
    assert.equal(await evaluate('document.querySelector("img[data-export-icon]").naturalWidth > 0'), true);
    const pixels = await evaluate(`(async()=>{
      const img=document.querySelector('img[alt="ChatGPT component snapshot"]');
      if(!img.src.startsWith('data:image/png;base64,'))return 'wrong format';
      await img.decode();
      const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
      const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
      return [canvas.width,canvas.height,...ctx.getImageData(12,40,1,1).data,...ctx.getImageData(220,40,1,1).data].join(',');
    })()`);
    assert.equal(pixels, '240,84,250,175,43,255,21,80,192,255');
    const sizes = await evaluate(`[...document.querySelectorAll('img[alt="ChatGPT component snapshot"]')].map(img=>img.naturalWidth+'x'+img.naturalHeight).join(',')`);
    assert.equal(sizes,'240x84,91x41,92x42');
    const colors = await evaluate(`[...document.querySelectorAll('img[alt="ChatGPT component snapshot"]')].slice(1).map(img=>{
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(img,0,0);return ctx.getImageData(15,15,1,1).data.join(',');
    }).join('|')`);
    assert.equal(colors,'0,143,49,255|236,48,0,255');
    assert.match(result.recoveryHtml, /Before tiles.*ChatGPT component snapshot.*After tiles/s);
    assert.match(result.recoveryHtml, /example.org\/saved.*Six.*restored together.*End/s);
    assert.doesNotMatch(result.recoveryHtml, /PRIVATE_LAYOUT|Future\.Widget/);
    for (const size of [4,9]) {
      const labels = await evaluate(`[...document.querySelectorAll('img[alt^="restored-${size}-"]')].filter(i=>i.src.startsWith("data:image/")&&i.naturalWidth>0).map(i=>i.alt).join(',')`);
      assert.equal(labels, Array.from({length:size}, (_,i) => 'restored-' + size + '-' + i).join(','));
    }
    assert.equal(await evaluate('document.body.textContent.includes("telescope mount") && document.body.textContent.includes("Visible label")'), true);
    assert.equal(await evaluate('document.querySelector(".export-source-note a").hash'), '#message-4');
    assert.equal(await evaluate('document.querySelectorAll("article .export-source-state").length'), 2);
    assert.equal(await evaluate('document.querySelector("#message-15 .export-source-state").textContent'), 'No saved reply text');
    assert.equal(await evaluate('document.querySelectorAll("article .export-number").length'), 41);
    assert.equal(await evaluate('[...document.querySelectorAll("#message-10 .message a")].map(a=>a.href).join(" ")'), 'https://example.org/one https://example.org/two');
    assert.equal(await evaluate('document.querySelector(".export-warning a").textContent'), '#2 ×2');
    assert.equal(await evaluate('document.querySelector(".export-warning a").click(); location.hash'), '#message-2');
    assert.equal(await evaluate('document.querySelector(":target .export-back").click(); location.hash'), '#export-warnings');
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'), true);
    await command('browsingContext.navigate', { context, url: pathToFileURL(path.join(out, 'cards.html')).href, wait: 'complete' });
    assert.equal(await evaluate('document.querySelectorAll("article").length'), 4);
    assert.equal(await evaluate('document.querySelectorAll("article .export-unavailable").length'), 0);
    const summary = { firefox: session.capabilities.browserVersion, matching: result.matching, renderedAnswers: result.renderedAnswers, earlierSnapshots: result.earlierSnapshots, timing: result.timing, recoveryWarnings: result.warningCount, formats: result.results, geometry, offlineImagesVerified: true, offscreenComponentPng: true, repairedGallerySizes: [4,9], repairedLeaves: 6, imageGroupImages: imageGroup ? 6 : 0, sampleRendered: files.includes('sample'), temporaryProfileOnly: true };
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(summary, null, 2)); console.log(JSON.stringify({ firefox: summary.firefox, matching: result.matching, timing: result.timing, formats: result.results.map(r => ({ format: r.format, messages: r.count, scrollWrites: r.scrollWrites })), geometry, sampleRendered: summary.sampleRendered }));
  } finally { clearTimeout(timer); ws?.close(); proc.kill(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });

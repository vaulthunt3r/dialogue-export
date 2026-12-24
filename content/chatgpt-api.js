(function () {
  if (globalThis.ChatArchiveApi) return;
  // A separate, on-demand reader for saved ChatGPT conversations. No page-world
  // injection, persistent token storage or intercepted requests.
  const maxResponseBytes = 32 * 1024 * 1024;
  const maxOutputCharacters = 16 * 1024 * 1024;
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  class PageFallback extends Error {}
  const fallback = (message, sourceDiagnostic, renderedLayout = false) => {
    const error = new PageFallback(message);
    if (sourceDiagnostic) error.sourceDiagnostic = sourceDiagnostic;
    error.renderedLayout = renderedLayout;
    throw error;
  };

  // Fixed categories and dimensions only. Never include prompts, tool text,
  // message/file IDs, URLs, arbitrary metadata values or image bytes.
  function imageStructure(path) {
    const images = [];
    let imageParts = 0;
    for (const node of path) {
      const message = node.message;
      for (const part of Array.isArray(message?.content?.parts) ? message.content.parts : []) {
        if (part?.content_type !== 'image_asset_pointer') continue;
        imageParts++;
        if (images.length >= 12) continue;
        const tool = message.author?.name;
        const pointer = typeof part.asset_pointer === 'string' ? part.asset_pointer : '';
        images.push({
          role: ['user', 'assistant', 'tool'].includes(message.author?.role) ? message.author.role : 'other',
          tool: ['dalle', 'image_gen', 'image_gen.text2im', 'imagegen', 'python'].includes(tool) ? tool : tool ? 'other' : 'none',
          channel: ['final', 'complete', 'analysis', 'commentary'].includes(message.channel) ? message.channel : message.channel ? 'other' : 'unset',
          contentType: ['text', 'multimodal_text'].includes(message.content.content_type) ? message.content.content_type : 'other',
          hidden: message.metadata?.is_visually_hidden_from_conversation === true,
          finished: message.status === 'finished_successfully',
          pointerKind: ['sediment', 'file-service', 'sandbox'].find(kind => pointer.startsWith(`${kind}:`)) || 'other',
          width: Number.isFinite(part.width) && part.width >= 0 ? part.width : null,
          height: Number.isFinite(part.height) && part.height >= 0 ? part.height : null
        });
      }
    }
    return { version: 1, reason: 'unmapped-tool-images', imageParts, truncated: imageParts > images.length, images };
  }

  function conversationId(url) {
    const parsed = new URL(url);
    if (parsed.origin !== 'https://chatgpt.com' || parsed.searchParams.get('temporary-chat') === 'true') return null;
    return parsed.pathname.match(new RegExp(`/c/(${uuid})/?$`, 'i'))?.[1].toLowerCase() || null;
  }

  function eligible(options) {
    return location.origin === 'https://chatgpt.com' && !options.selectedOnly &&
      ['txt', 'md', 'html', 'pdf', 'json'].includes(options.outputFormat);
  }

  async function readJson(response, limit, check) {
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      throw new Error('The conversation data exceeds the direct export memory limit. No file was saved.');
    }
    if (!response.headers.get('content-type')?.includes('application/json') || !response.body?.getReader) {
      await response.body?.cancel();
      fallback('Direct export returned an unsupported response.');
    }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let bytes = 0, text = '';
    try {
      for (;;) {
        check();
        let chunk;
        try { chunk = await reader.read(); }
        catch (_) { fallback('The direct download was interrupted.'); }
        const { done, value } = chunk;
        if (done) break;
        bytes += value.byteLength;
        if (bytes > limit) throw new Error('The conversation data exceeds the direct export memory limit. No file was saved.');
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      check();
      try { return JSON.parse(text); }
      catch (_) { fallback('Direct export returned invalid conversation data.'); }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }

  function activePath(raw, expectedId) {
    const ids = [raw?.conversation_id, raw?.id].filter(value => value != null);
    if (!ids.length) fallback('The server did not identify this conversation.');
    if (ids.some(id => typeof id !== 'string' || id.toLowerCase() !== expectedId)) {
      throw new Error('The server returned a different conversation. Export stopped; no file was saved.');
    }
    const mapping = raw.mapping;
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || typeof raw.current_node !== 'string') {
      fallback('The current conversation branch is unavailable.');
    }
    const path = [], seen = new Set();
    let id = raw.current_node;
    while (id !== null) {
      if (typeof id !== 'string' || seen.has(id) || !Object.hasOwn(mapping, id)) fallback('The conversation branch is incomplete.');
      seen.add(id);
      const node = mapping[id];
      if (!node || node.id !== id || !Object.hasOwn(node, 'parent')) fallback('The conversation branch is incomplete.');
      path.push(node);
      id = node.parent;
    }
    // Never recover a broken branch by concatenating every node in the mapping.
    return path.reverse();
  }

  // Transform prose only. Code fences (including longer/tilde fences), indented
  // code and inline code retain their exact contents, even when links are off.
  function mapProse(source, transform, plain = false) {
    let fence = null, cursor = 0;
    return source.split(/(?<=\n)/).map(line => {
      const start = cursor;
      cursor += line.length;
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n)?$/);
      if (fence) {
        if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
          fence = null;
          return plain ? '' : line;
        }
        return line;
      }
      if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
        fence = marker[1];
        return plain ? '' : line;
      }
      if (/^( {4}|\t)/.test(line)) return line;
      let result = '', offset = 0;
      const runs = /`+/g;
      let opening;
      while ((opening = runs.exec(line))) {
        const closingRuns = /`+/g;
        closingRuns.lastIndex = runs.lastIndex;
        let closing;
        while ((closing = closingRuns.exec(line)) && closing[0].length !== opening[0].length) {}
        if (!closing) continue;
        result += transform(line.slice(offset, opening.index), start + offset);
        result += plain ? line.slice(opening.index + opening[0].length, closing.index)
          : line.slice(opening.index, closingRuns.lastIndex);
        offset = closingRuns.lastIndex;
        runs.lastIndex = offset;
      }
      return result + transform(line.slice(offset), start + offset);
    }).join('');
  }

  const labelText = value => String(value || '').replace(/[\[\]\\\r\n]/g, ' ');
  const referenceTypes = ['webpage', 'webpages', 'grouped_webpages', 'entity', 'url', 'link', 'source', 'filecite', 'file_citation', 'file', 'image', 'images', 'image_v2', 'image_gen', 'image_group', 'citation', 'code', 'video', 'navlist', 'filenavlist', 'finance', 'weather', 'sports', 'product', 'products'];
  const markerNames = ['cite', 'filecite', 'url', 'image', 'image_group', 'image_gen', 'entity', 'navlist', 'filenavlist', 'video', 'finance', 'weather', 'sports', 'product', 'products', 'file', 'download', 'table', 'map'];
  const markerPattern = /\uE200[^\uE201]*\uE201/g;
  const imageReferenceTypes = ['image', 'images', 'image_v2', 'image_group'];
  // Only fixed categories, field presence and counts leave the parser. Never
  // copy marker payloads, unknown type names, labels, URLs or reference IDs.
  function referenceStructure(message, options, token, hasLayout = false) {
    const category = (value, allowed) => allowed.includes(value) ? value : value == null ? 'unset' : 'other';
    const refs = Array.isArray(message.metadata?.content_references) ? message.metadata.content_references : [];
    const matching = refs.filter(ref => ref?.matched_text === token);
    const fields = ['type', 'matched_text', 'items', 'fallback_items', 'safe_urls', 'images', 'url', 'href', 'name', 'alt', 'filename', 'file_name', 'entity_data', 'image_url', 'content_url', 'original_content_url', 'thumbnail_url', 'asset_pointer', 'file_id', 'title', 'citation_format', 'image_result', 'image_search_query'];
    const present = value => value && typeof value === 'object' ? fields.filter(key => Object.hasOwn(value, key)) : [];
    const describe = ref => ({
      type: category(ref?.type, referenceTypes),
      matches: ref?.matched_text === token,
      fields: present(ref),
      items: Array.isArray(ref?.items) ? ref.items.length : 0,
      fallbackItems: Array.isArray(ref?.fallback_items) ? ref.fallback_items.length : 0,
      images: Array.isArray(ref?.images) ? ref.images.length : 0,
      firstItemFields: present(ref?.items?.[0]),
      firstImageFields: present(ref?.images?.[0]),
      firstImageResultFields: present(ref?.images?.[0]?.image_result)
    });
    const sample = [...matching.slice(0, 6), ...refs.filter(ref => ref?.matched_text !== token).slice(0, 6)].slice(0, 8);
    const marker = typeof token === 'string' ? token.slice(1, -1).split('\uE202') : [];
    return {
      version: 2, reason: 'unsupported-rich-reference',
      context: category(message.author?.role, ['user', 'assistant', 'activity', 'tool']),
      format: category(options.outputFormat, ['txt', 'md', 'html', 'pdf', 'json']),
      marker: category(marker[0], markerNames),
      markerParts: marker.length, hasLayout,
      referenceCount: refs.length, matchingReferenceCount: matching.length,
      referencesTruncated: refs.length > sample.length,
      references: sample.map(describe)
    };
  }

  // These are display values, not Markdown, component markup or search
  // instructions. Encode punctuation before the Markdown parser sees it.
  function referenceLabel(value, markdown) {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\u0000-\u0008\uE200-\uE202]/.test(value)) return '';
    const label = value.trim().replace(/\s+/g, ' ');
    return markdown ? label.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g, c => `&#${c.charCodeAt(0)};`) : label;
  }

  function htmlReferenceFallback(token, ref, markdown) {
    const label = value => referenceLabel(value, markdown);
    const entity = '\uE200entity\uE202';
    if (token.startsWith(entity) && token.length < 8192) {
      // Self-contained entity tuples store [kind, display name, description].
      // Opaque IDs, free-form payloads and descriptions are never labels.
      let tuple;
      try { tuple = JSON.parse(token.slice(entity.length, -1)); } catch (_) {}
      if (Array.isArray(tuple) && [2, 3].includes(tuple.length) && tuple.every(value => typeof value === 'string') &&
          /^[a-z][a-z0-9_ -]{0,63}$/i.test(tuple[0])) return label(tuple[1]);
    }
    if (!ref) return '';
    if (['file', 'filecite', 'file_citation', 'filenavlist'].includes(ref.type)) {
      const items = Array.isArray(ref.items) && ref.items.length ? ref.items : [ref];
      const names = items.map(file => label(file?.file_name || file?.filename || file?.name || file?.title || file?.alt));
      if (names.every(Boolean)) return names.map(name => `[File: ${name}]`).join(', ');
    }
    // Only an explicit alternative from the exact matching record can stand
    // in for an unknown widget. Never print its raw marker or object payload.
    return label(ref.alt) || (ref.type === 'entity' ? label(ref.title) : '');
  }

  function referenceLinks(links, markdown, includeLinks, recoverHtml) {
    const seen = new Set();
    const rendered = links.flatMap(item => {
      const url = item?.url || item?.href;
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || seen.has(url)) return [];
      if (recoverHtml && /[\s<>\u0000-\u001f]/.test(url)) return [];
      try {
        const parsed = new URL(url);
        if (parsed.username || parsed.password) return [];
      } catch (_) { return []; }
      seen.add(url);
      const title = item.title || item.name || item.attribution || (recoverHtml && item.alt);
      const label = recoverHtml ? referenceLabel(title, markdown) || (includeLinks && referenceLabel(url, markdown)) || 'Source'
        : labelText(typeof title === 'string' ? title : url);
      return [includeLinks ? markdown ? `[${label}](<${url.replace(/[<>\r\n]/g, encodeURIComponent)}>)` : `${label} (${url})` : label];
    });
    return rendered.length ? `(${rendered.join('; ')})` : null;
  }

  const markerMetadata = new Set(['type', 'matched_text', 'start_idx', 'end_idx', 'alt', 'safe_urls']);
  const emptyField = value => value == null || (typeof value === 'string' && !value.trim()) ||
    (Array.isArray(value) && !value.length);

  function singlePartReference(token, ref, markdown, includeLinks, hasText) {
    if (markerNames.includes(token.slice(1, -1)) || referenceTypes.includes(ref.type) || typeof ref.type !== 'string' ||
        !Object.hasOwn(ref, 'alt') || !Object.hasOwn(ref, 'safe_urls')) return null;
    if (ref.type === 'hidden') return hasText ? '' : '[No visible content]';
    const label = referenceLabel(ref.alt, markdown) || referenceLabel(ref.alt?.text, markdown);
    if (label) return label;
    if (!emptyField(ref.alt) || Object.entries(ref).some(([key, value]) => !markerMetadata.has(key) && !emptyField(value))) return null;
    // Only consider the exact marker's own destinations. They are ordinary
    // links in the output, never images, requests, or global search results.
    if (Array.isArray(ref.safe_urls) && ref.safe_urls.length) {
      return referenceLinks(ref.safe_urls.map(url => ({ url })), markdown, includeLinks, true);
    }
    // Ignore empty separators inside prose, never an entire unknown answer.
    return hasText && emptyField(ref.safe_urls) ? '' : null;
  }

  function referenceText(ref, markdown, includeLinks, addImage, warn) {
    const items = [...(Array.isArray(ref.items) ? ref.items : []), ...(Array.isArray(ref.fallback_items) ? ref.fallback_items : [])];
    const list = warn && ['navlist', 'filenavlist'].includes(ref.type);
    const single = warn && ['citation', 'url', 'link', 'source', 'webpage'].includes(ref.type);
    if (list || single || ['webpage', 'webpages', 'grouped_webpages'].includes(ref.type)) {
      const links = items.length ? items : single && (ref.url || ref.href) ? [ref]
        : list ? [] : (Array.isArray(ref.safe_urls) ? ref.safe_urls : []).map(url => ({ url }));
      return referenceLinks(links, markdown, includeLinks, !!warn);
    }
    if (ref.type === 'entity' && (ref.name || ref.entity_data?.name)) {
      const name = ref.name || ref.entity_data.name;
      return warn ? referenceLabel(name, markdown) || null : labelText(name);
    }
    if (!warn && ref.type === 'file' && (ref.name || ref.alt)) return `[File: ${labelText(ref.name || ref.alt)}]`;
    if (imageReferenceTypes.includes(ref.type)) {
      if (!addImage) return '[Image gallery; image data is not included in this text export.]';
      if (!Array.isArray(ref.images) || !ref.images.length) {
        if (warn) { warn('IMAGE_GALLERY_UNAVAILABLE'); return '[Image gallery unavailable]'; }
        fallback('This image gallery needs collection from the page.');
      }
      return ref.images.map(entry => {
        // image_group wraps each search result; the exact matched marker binds
        // the gallery to this message. Queries and safe_urls are not images.
        const image = ref.type === 'image_group' ? entry?.image_result ?? entry : entry;
        if (!image || typeof image !== 'object' || Array.isArray(image)) return addImage({});
        const url = window.ChatArchiveMarkdown.referenceImageUrl(image, ref.type !== 'image_group');
        return addImage({ url }, image.title || image.alt || 'Image');
      }).join('\n\n');
    }
    return null;
  }

  function bindRepeatedReferences(source, repeated) {
    // Literal code neither consumes a record nor supplies a caption or a URL.
    // The API can count Unicode code points, while JS indexes UTF-16 units.
    let cursor = 0, pairs = 0;
    mapProse(source, (prose, base) => {
      for (const match of prose.matchAll(markerPattern)) {
        const group = repeated.get(match[0]);
        if (!group) continue;
        const start = base + match.index;
        for (; cursor < start; cursor++) if (source.codePointAt(cursor) > 0xffff) pairs++;
        group.positions.push({ start, point: start - pairs });
      }
      return prose;
    });
    for (const [token, group] of repeated) {
      const { rows, positions } = group;
      if (rows.every(row => row.start_idx == null && row.end_idx == null)) {
        if (rows.length !== positions.length) group.rows = [];
        continue;
      }
      const indexed = new Map();
      for (const row of rows) {
        if (!Number.isSafeInteger(row.start_idx)) continue;
        indexed.set(row.start_idx, indexed.has(row.start_idx) ? null : row);
      }
      const at = (offset, length) => {
        const row = indexed.get(offset);
        return row && (row.end_idx == null || row.end_idx === offset + length) ? row : null;
      };
      const units = positions.map(p => at(p.start, token.length));
      const length = Array.from(token).length;
      const points = positions.map(p => at(p.point, length));
      // Use a single coordinate system. Never combine partially matching
      // offsets that could assign the same destination to two occurrences.
      if (points.every(Boolean) && !units.every(Boolean)) group.rows = points;
      else if (units.every(Boolean) && !points.every(Boolean)) group.rows = units;
      else group.rows = units.map((ref, index) => ref === points[index] ? ref : null);
    }
  }

  function messageContent(message, options, assets = [], warnings = null, warn = null) {
    const rich = ['html', 'pdf'].includes(options.outputFormat);
    const imagesEnabled = (message.author?.role === 'user' ? options.includeUserImages : options.includeAssistantImages) !== false;
    const usedImages = new Set();
    const addImage = (source, alt = 'Image') => {
      if (!imagesEnabled) return '';
      if (typeof source.pointer !== 'string' || !source.pointer) {
        if (typeof source.url !== 'string' || !source.url) {
          if (warn) { warn('IMAGE_REFERENCE_NOT_FOUND'); return '[Image unavailable]'; }
          fallback('An image has no downloadable reference.');
        }
        source = { url: source.url };
      }
      usedImages.add(source.pointer || source.url);
      const index = assets.push(source) - 1;
      return `![${labelText(alt)}](archive-asset:${index})`;
    };
    const content = message.content;
    if (!content || !['text', 'multimodal_text'].includes(content.content_type) || !Array.isArray(content.parts)) {
      if (warn) { warn('MESSAGE_TYPE'); return '[Unsupported message]'; }
      fallback('This message type needs collection from the page.');
    }
    const chunks = content.parts.map(part => {
      if (typeof part === 'string') return part;
      if (warn && part?.content_type === 'text' && typeof part.text === 'string') return part.text;
      if (part?.content_type === 'image_asset_pointer') return rich ? addImage({ pointer: part.asset_pointer, url: part.url }, part.name || 'Image') : '[Image attachment; image data is not included in this text export.]';
      if (part?.content_type === 'file_asset_pointer') return `[File attachment: ${labelText(part.name || part.filename || 'file')}]`;
      if (warn) { warn('ATTACHMENT_TYPE'); return '[Unsupported attachment]'; }
      fallback('This attachment type needs collection from the page.');
    });
    let source = chunks.join('\n');
    // A visible answer can carry text directly alongside empty text parts.
    // Never read tool payloads or substitute text for excluded media.
    if (warn && message.author?.role === 'assistant' && content.content_type === 'text' &&
        typeof content.text === 'string' && !source.trim() && content.parts.every(part => typeof part === 'string' || part?.content_type === 'text')) {
      source = content.text;
    }
    // Recognize layout notation outside literal code. The static renderer uses
    // saved values and exact references; it never executes component source.
    let hasLayout = false;
    if (rich && message.author?.role === 'assistant') mapProse(source, prose => {
      // Component names identify the rendered UI even without attributes, or
      // when a different attribute comes first. Cite is case-sensitive here:
      // lowercase <cite> is ordinary HTML that the Markdown renderer escapes.
      if (/<(?:AsyncImage|Entity|card|box|row|column|grid|grid-item|title|badge|text|caption|divider|spacer|svg)(?=[\s/>])/i.test(prose) || /<Cite(?=[\s/>])/.test(prose)) {
        hasLayout = true;
        if (!window.ChatArchiveComponents) fallback('This rich content needs collection from the page.', null, true);
      }
      return prose;
    });
    const markdown = options.outputFormat === 'md' || rich;
    const references = new Map(), byId = new Map(), repeated = new Map();
    const contentReferences = message.metadata?.content_references || [];
    if (!Array.isArray(contentReferences)) {
      if (!warn) fallback('This reference format needs collection from the page.');
      warn('REFERENCE_FORMAT');
    }
    // Resolve only markers actually used in prose. Unused metadata, including
    // references inside code samples, must not initiate downloads or abort a chat.
    for (const ref of Array.isArray(contentReferences) ? contentReferences : []) {
      if (typeof ref?.matched_text === 'string' && ref.matched_text.startsWith('\uE200')) {
        const key = ref.matched_text;
        if (warn && references.has(key)) {
          if (!repeated.has(key)) repeated.set(key, { rows: [references.get(key)], positions: [], next: 0 });
          repeated.get(key).rows.push(ref);
        } else references.set(key, ref);
      } else if (warn && !ref?.matched_text && Array.isArray(ref?.refs)) {
        // A citation can carry an exact turn reference without matched_text.
        // Only bind a single, unambiguous record from this same message.
        const ids = window.ChatArchiveMarkdown?.referenceIds?.(ref) || [];
        if (ids.length !== 1 || !/^turn\d+(?:file|search|view|news)\d+$/.test(ids[0])) continue;
        const file = ['file', 'filecite', 'file_citation'].includes(ref.type);
        if (!file && !['webpage', 'webpages', 'grouped_webpages', 'citation'].includes(ref.type)) continue;
        const key = `\uE200${file ? 'filecite' : 'cite'}\uE202${ids[0]}\uE201`;
        byId.set(key, byId.has(key) ? null : ref);
      }
    }
    if (repeated.size) bindRepeatedReferences(source, repeated);
    const resolved = new Map();
    let hasText;
    source = mapProse(source, prose => prose.replace(markerPattern, token => {
      // Some saved text uses an explicit label/URL marker. Its destination is
      // self-contained; no source-page or image-query inference is necessary.
      if ((!references.has(token) || warn) && token.startsWith('\uE200url\uE202')) {
        const parts = token.slice(1, -1).split('\uE202');
        const target = parts[2];
        let url;
        try { if (parts.length === 3 && /^https?:\/\//i.test(target) && !/[\s<>\u0000-\u001f]/.test(target)) url = new URL(target); } catch (_) {}
        if (url && !url.username && !url.password) {
          const label = warn ? referenceLabel(parts[1], markdown) || (options.includeLinks === false ? 'Source' : url.href)
            : labelText(parts[1] || url.href);
          if (options.includeLinks === false) return label;
          return markdown ? `[${label}](<${url.href}>)` : `${label} (${url.href})`;
        }
      }
      const group = repeated.get(token);
      const ref = group ? group.rows[group.next++] : references.get(token) || byId.get(token);
      const cacheKey = ref || token;
      if (resolved.has(cacheKey)) return resolved.get(cacheKey);
      if (ref) {
        if (rich && !imagesEnabled && imageReferenceTypes.includes(ref.type)) return '';
        try {
          let value = referenceText(ref, markdown, options.includeLinks !== false, rich ? addImage : null, warn);
          if (warn && value === null && !hasLayout && message.author?.role === 'assistant' && !token.includes('\uE202')) {
            hasText ??= !!source.replace(markerPattern, '').trim();
            value = singlePartReference(token, ref, markdown, options.includeLinks !== false, hasText);
          }
          if (value !== null) { resolved.set(cacheKey, value); return value; }
        } catch (error) {
          if (error instanceof PageFallback && !error.sourceDiagnostic) error.sourceDiagnostic = referenceStructure(message, options, token, hasLayout);
          throw error;
        }
      } else if (token.startsWith('\uE200cite\uE202')) {
        if (warnings) warnings.unavailableCitations++;
        return '[Source link unavailable]';
      }
      if (warn) {
        const alternative = htmlReferenceFallback(token, ref, markdown);
        if (alternative) { resolved.set(cacheKey, alternative); return alternative; }
        warn('RICH_REFERENCE', true, () => {
          const info = referenceStructure(message, options, token, hasLayout);
          const match = info.references.find(r => r.matches);
          return { context: info.context, marker: info.marker, markerParts: info.markerParts, hasLayout,
            matches: info.matchingReferenceCount, type: match?.type || 'unset', fields: match?.fields || [],
            ...(group && !ref ? { ambiguous: true } : {}),
            ...(ref && Object.hasOwn(ref, 'alt') ? { altKind: emptyField(ref.alt) ? 'empty' : typeof ref.alt } : {}),
            ...(Array.isArray(ref?.safe_urls) ? { urlCount: ref.safe_urls.length } : {}) };
        });
        return '[Unsupported reference]';
      }
      fallback('This rich content needs collection from the page.', referenceStructure(message, options, token, hasLayout), hasLayout);
    }));
    const attachments = message.metadata?.attachments;
    if (Array.isArray(attachments)) {
      for (const file of attachments) {
        if (rich && (/^image\//i.test(file?.mime_type || file?.type || '') || /\.(png|jpe?g|webp|gif|svg)$/i.test(file?.name || file?.filename || ''))) {
          const imageSource = { pointer: file.asset_pointer || ((file.id || file.file_id) ? `file-service://${file.id || file.file_id}` : null), url: file.url };
          if (usedImages.has(imageSource.pointer || imageSource.url) || usedImages.has(`sediment://${file.id || file.file_id}`)) continue;
          source += '\n\n' + addImage(imageSource, file.name || file.file_name || 'Image');
          continue;
        }
        if (/^image\//i.test(file?.mime_type || '') && chunks.some(chunk => chunk.startsWith('[Image attachment;'))) continue;
        source += `\n\n[Attachment: ${labelText(file?.name || file?.file_name || file?.filename || 'file')}]`;
      }
    }
    if (rich) return source;
    return mapProse(source, prose => {
      let result = prose.replace(/!?\[([^\]\n]*)\]\((<(?:[^>\n]*)>|[^\s)]*(?:\([^)]*\)[^\s)]*)*)(?:\s+"[^"\n]*")?\)/g,
        (match, label, target) => options.includeLinks === false ? label : markdown ? match : `${label} (${target.replace(/^<|>$/g, '')})`);
      if (!markdown) result = result.replace(/^ {0,3}#{1,6} /gm, '').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1');
      return result;
    }, !markdown);
  }

  // These counts travel with their own message through multipart staging.
  // Never store source text, identifiers, links or arbitrary type names here.
  function addIssue(item, code, describe) {
    const counts = item.htmlWarnings ||= {};
    counts[code] = (counts[code] || 0) + 1;
    if (!describe || counts[code] > 2) return;
    if (code === 'RICH_REFERENCE') (item.referenceIssues ||= []).push(describe());
    else {
      const components = item.componentIssues ||= [];
      if (components.length < 2 && !components.some(issue => issue.code === code)) components.push(describe());
    }
  }

  function savedActivity(message, options, warnings, recoverHtml) {
    if (!options.includeActivity || message.author?.role !== 'assistant' || message.metadata?.is_visually_hidden_from_conversation ||
        (message.recipient && message.recipient !== 'all')) return [];
    const content = message.content || {}, metadata = message.metadata || {};
    let entries = [];
    if (content.content_type === 'thoughts') {
      if (!Array.isArray(content.thoughts) || !content.thoughts.length) {
        entries = [{ title: 'Thinking', value: 'The saved conversation does not contain the text of this activity section.' }];
      } else entries = content.thoughts.map(thought => {
        if (!thought || (thought.content != null && typeof thought.content !== 'string') || (thought.summary != null && typeof thought.summary !== 'string')) {
          if (recoverHtml) return { title: 'Thinking', value: '[Activity unavailable]', unsupported: true };
          fallback('This saved activity format is not supported.');
        }
        return { title: thought.summary?.trim() || 'Thinking', value: thought.content || '' };
      });
    } else if (content.content_type === 'text' && (message.channel === 'commentary' || metadata.is_thinking_preamble_message === true)) {
      if (!Array.isArray(content.parts) || content.parts.some(part => typeof part !== 'string')) {
        if (!recoverHtml) fallback('This saved activity format is not supported.');
        entries = [{ title: 'Working', value: '[Activity unavailable]', unsupported: true }];
      } else entries = [{ title: 'Working', value: content.parts.join('\n') }];
    }
    // Raw tool calls, analysis-channel text and reasoning_recap service records
    // are not the user-facing Working/Thinking sections.
    return entries.map(({ title, value, unsupported }) => {
      const activityMessage = { author: { role: 'activity' }, content: { content_type: 'text', parts: [value] }, metadata: { content_references: metadata.content_references || [] } };
      const base = { ...options, includeAssistantImages: false };
      if (recoverHtml) {
        const activity = { title, expanded: true };
        const warn = (code, tryPage, describe) => addIssue(activity, code, describe);
        if (unsupported) warn('ACTIVITY_TYPE');
        const source = messageContent(activityMessage, base, [], warnings, warn);
        activity.markdown = source;
        activity.text = messageContent(activityMessage, { ...base, outputFormat: 'txt' }, [], null, () => {});
        activity.html = window.ChatArchiveMarkdown.render(source, { includeLinks: options.includeLinks !== false, includeImages: false, warn }).html;
        return activity;
      }
      const markdown = messageContent(activityMessage, { ...base, outputFormat: 'md' }, [], warnings);
      const text = messageContent(activityMessage, { ...base, outputFormat: 'txt' });
      const html = window.ChatArchiveMarkdown ? window.ChatArchiveMarkdown.render(messageContent(activityMessage, { ...base, outputFormat: 'html' }),
        { includeLinks: options.includeLinks !== false, includeImages: false }).html : '';
      if (['html', 'pdf'].includes(options.outputFormat) && !window.ChatArchiveMarkdown) throw new Error('The HTML renderer is unavailable. Reload the conversation tab.');
      return { title, expanded: true, text, markdown, html };
    });
  }

  // Status is attached to the saved message, independently of whether the
  // exporter could read it. Keep raw provider values out of diagnostics.
  function responseState(message) {
    const status = message.status, meta = message.metadata || {};
    const finish = meta.finish_details?.type || meta.finish_reason;
    if (['failed', 'error', 'finished_error'].includes(status)) return 'failed';
    if (['finished_partial', 'interrupted', 'cancelled', 'canceled', 'stopped'].includes(status) ||
        ['length', 'max_tokens', 'interrupted', 'cancelled', 'canceled'].includes(finish)) return 'partial';
    const normalEnd = message.end_turn === true && finish === 'stop';
    const content = message.content?.parts;
    if (Array.isArray(content) && content.some(part => typeof part === 'string' ? part.trim() : part?.text || part?.asset_pointer) &&
        message.end_turn !== false && meta.is_complete !== false &&
        (['completed', 'complete', 'succeeded'].includes(status) || normalEnd)) return null;
    return status === 'in_progress' ? 'in_progress' : 'unknown';
  }

  function markResponseStates(records, visibleIds, candidates, emptyTurns) {
    // A tool, hidden turn or a discarded branch does not make the latest
    // answer historical. Require a later exported question for that.
    let laterQuestion = false, laterMessage = false;
    for (let i = records.length - 1; i >= 0; i--) {
      const { item, generated, turn } = records[i];
      if (item.responseStatus) {
        const status = item.responseStatus;
        status.earlier = laterQuestion;
        const historical = laterQuestion && !generated && item.role === 'assistant' &&
          ['in_progress', 'partial'].includes(status.state);
        const canSupplement = historical && !item.htmlWarnings && !item.media?.length &&
          !/<(?!\/?p>|br\s*\/?>)/i.test(item.html) && visibleIds.includes(item.id);
        if (historical && status.hasContent) {
          item.responseNote = status.state;
          delete item.responseStatus;
        } else if (historical && emptyTurns && status.state === 'in_progress' && !item.htmlWarnings && !item.media?.length) {
          // Keep the original ID for page matching. Resolve empty records only
          // after the page and any generated images in this turn are known.
          item.html = '';
          emptyTurns.set(turn, []);
        } else {
          const live = !laterMessage && status.state === 'in_progress';
          addIssue(item, live ? 'RESPONSE_IN_PROGRESS' : 'RESPONSE_UNFINISHED');
        }
        // Only a previous turn can be supplemented from a stable page
        // answer. Never replace an active snapshot or lose saved media.
        if (canSupplement) candidates.add(item.id);
      }
      if (item.role === 'user') laterQuestion = true;
      if (!generated) laterMessage = true;
    }
  }

  function resolveEmptyTurns(data, emptyTurns) {
    if (!emptyTurns.size) return;
    const remove = new Set();
    for (const items of emptyTurns.values()) {
      // A verified page replacement has already cleared responseStatus.
      const empty = items.filter(item => item.responseStatus?.state === 'in_progress' && !item.html && !item.htmlWarnings);
      if (!empty.length) continue;
      for (const item of empty) remove.add(item);
      const reply = items.find(item => item.role === 'assistant' && !remove.has(item));
      const activity = empty.find(item => item.activities?.length);
      if (reply) {
        // Normalization assigns all activity to the first assistant in a turn.
        if (activity) reply.activities = activity.activities;
      } else {
        const question = items.find(item => item.role === 'user');
        if (question) question.noSavedReplyText = true;
        if (activity) {
          delete activity.responseStatus;
          remove.delete(activity);
        }
      }
    }
    if (!remove.size) return;
    data.messages = data.messages.filter(item => !remove.has(item));
    data.messages.forEach((item, order) => { item.order = order; });
  }

  function normalize(raw, url, options, visibleIds = [], { renderedMessage, pageCandidates, emptyTurns } = {}) {
    const path = activePath(raw, conversationId(url));
    const pathIds = new Set(path.map(node => node.message?.id).filter(Boolean));
    if (visibleIds.some(id => !pathIds.has(id))) fallback('The displayed branch differs from the server branch.');
    const jsonExport = options.outputFormat === 'json', rich = ['html', 'pdf', 'json'].includes(options.outputFormat);
    // Only the single saved-chat HTML reader requests recovery. The archive,
    // strict format checks and other formats keep their original contract.
    const recoverHtml = options.outputFormat === 'html' && !!pageCandidates;
    const contentOptions = jsonExport ? { ...options, outputFormat: 'md' } : options;
    const records = [], messages = [], seen = new Set(), assistantImages = new Map(), activityByTurn = new Map();
    const referenceWarnings = { unavailableCitations: 0 };
    let size = 0, turn = 0, componentMessages = 0, unavailableCitations = 0;
    for (const [pathIndex, node] of path.entries()) {
      const message = node.message;
      if (!message) continue;
      const role = message.author?.role, meta = message.metadata || {};
      if (role === 'user') turn++;
      const state = !message.status || message.status === 'finished_successfully' ? null
        : recoverHtml && role === 'assistant' ? responseState(message) : 'unknown';
      const unfinished = state !== null;
      const activities = savedActivity(message, options, referenceWarnings, recoverHtml);
      if (activities.length) {
        if (unfinished) {
          if (!recoverHtml) fallback('Wait for the activity to finish before direct export.');
          addIssue(activities[0], 'ACTIVITY_UNFINISHED');
        }
        if (typeof message.id !== 'string' || !message.id || seen.has(message.id)) fallback('Message identifiers in the response are ambiguous.');
        seen.add(message.id);
        if (!activityByTurn.has(turn)) activityByTurn.set(turn, { id: message.id, index: pathIndex, createTime: message.create_time, activities: [] });
        activityByTurn.get(turn).activities.push(...activities);
        size += activities.reduce((sum, activity) => sum + activity.title.length + activity.text.length + activity.markdown.length + activity.html.length, 0);
        if (size > maxOutputCharacters) throw new Error('This export exceeds the content memory limit. No partial file was saved.');
        continue;
      }
      if (['thoughts', 'reasoning_recap'].includes(message.content?.content_type)) continue;
      const generated = rich && !jsonExport && role === 'tool';
      if (generated && options.includeAssistantImages === false) continue;
      if (!['user', 'assistant'].includes(role) && !generated) continue;
      // Hidden tool records can repeat visible image outputs. Filter them before
      // deciding to fall back or budgeting any images, just like hidden answers.
      if (meta.is_visually_hidden_from_conversation || meta.is_thinking_preamble_message ||
          ['is_reasoning', 'reasoning_ended'].includes(meta.reasoning_status)) continue;
      const item = { id: message.id, role: generated ? 'assistant' : role };
      const warn = recoverHtml ? (code, tryPage = false, describe) => {
        addIssue(item, code, describe);
        // Keep a single snapshot of incomplete answers. A live page replacement
        // may already be a different revision and would erase the status warning.
        if (!tryPage || unfinished || role !== 'assistant') return;
        if (code === 'RICH_REFERENCE' && !item.referenceIssues[0].hasLayout && !visibleIds.includes(item.id)) return;
        pageCandidates.add(item.id);
      } : null;
      let contentMessage = message;
      if (generated) {
        const parts = Array.isArray(message.content?.parts) ? message.content.parts.filter(part => part?.content_type === 'image_asset_pointer') : [];
        if (!parts.length || message.channel === 'analysis') continue;
        const recognized = message.content.content_type === 'multimodal_text' &&
          (!message.channel || ['commentary', 'final', 'complete'].includes(message.channel));
        if (!warn && (!recognized || message.status !== 'finished_successfully' ||
            parts.some(part => typeof part.asset_pointer !== 'string' || !part.asset_pointer))) {
          fallback('This generated-image response needs collection from the page.', imageStructure(path));
        }
        // Never pass raw tool prose, prompts or execution metadata to the renderer.
        if (!recognized) warn('GENERATED_IMAGE_TYPE');
        contentMessage = { content: recognized ? { content_type: 'multimodal_text', parts }
          : { content_type: 'text', parts: ['[Generated image unavailable]'] }, metadata: {} };
      } else if ((message.channel && !['final', 'complete'].includes(message.channel)) ||
          (message.recipient && message.recipient !== 'all') ||
          (meta.disable_turn_actions === true && meta.hide_inline_actions === true)) continue;
      if (unfinished && !recoverHtml) fallback('Wait for the response to finish before direct export.');
      if (typeof message.id !== 'string' || !message.id || seen.has(message.id)) fallback('Message identifiers in the response are ambiguous.');
      seen.add(message.id);
      const assets = [];
      let value = '', pageMessage = null, rendered = null;
      try {
        value = messageContent(contentMessage, contentOptions, assets, referenceWarnings, warn);
        if (unfinished) {
          item.responseStatus = { state, hasContent: !!value.trim() };
          if (!item.responseStatus.hasContent) value = '[No saved content]';
        }
        if (rich && value.trim()) {
          if (!window.ChatArchiveMarkdown) throw new Error('The HTML renderer is unavailable. Reload the conversation tab.');
          rendered = window.ChatArchiveMarkdown.render(value, { assets, includeLinks: options.includeLinks !== false,
            includeImages: !jsonExport && (role === 'user' ? options.includeUserImages : options.includeAssistantImages) !== false,
            allowComponents: role === 'assistant', references: Array.isArray(meta.content_references) ? meta.content_references : [],
            metadata: meta, warn });
        }
      }
      catch (error) {
        if (rich && !jsonExport && role === 'assistant' && (error.componentUnsupported || error instanceof PageFallback && error.renderedLayout) && renderedMessage) {
          pageMessage = renderedMessage(message.id);
        }
        if (!pageMessage?.html?.trim()) {
          if (error.componentUnsupported) fallback(error.message, error.componentDiagnostic ? {
            ...error.componentDiagnostic, format: options.outputFormat
          } : null, true);
          throw error;
        }
      }
      if (!pageMessage && !value.trim()) continue;
      if (pageMessage) item.html = pageMessage.html;
      else if (rich) {
        item.html = rendered.html;
        if (rendered.componentCount) componentMessages++;
        unavailableCitations += rendered.unavailableCitations || 0;
        if (rendered.images.length) item.media = rendered.images;
        if (role === 'assistant') {
          if (recoverHtml && !unfinished && item.componentIssues?.length) {
            restoreMarkdown(meta, item, rendered, options);
            if (!item.htmlWarnings) pageCandidates.delete(item.id);
          }
          if (!assistantImages.has(turn)) assistantImages.set(turn, new Set());
          for (const image of item.media || []) if (image.source.pointer) assistantImages.get(turn).add(image.source.pointer);
        }
      } else item[options.outputFormat === 'md' ? 'markdown' : 'text'] = value;
      if (jsonExport) { item.markdown = value; item.text = messageContent(contentMessage, { ...options, outputFormat: 'txt' }); }
      size += (item.html || value).length + (jsonExport ? item.markdown.length + item.text.length : 0) + message.id.length;
      if (size > maxOutputCharacters) throw new Error('This export exceeds the content memory limit. No partial file was saved.');
      if (options.includeTimestamps && Number.isFinite(message.create_time) && message.create_time > 0) {
        const date = new Date(message.create_time * 1000);
        if (Number.isFinite(date.getTime())) { item.createdAt = date.toISOString(); item.messageId = message.id; }
      }
      records.push({ item, generated, turn, pathIndex, fromPage: !!pageMessage });
    }
    if (recoverHtml) markResponseStates(records, visibleIds, pageCandidates, emptyTurns);
    if (pageCandidates?.size) {
      // A page answer might already include this turn's generated image.
      // In that case keep the independently identified API messages.
      const imageTurns = new Set(records.filter(record => record.generated).map(record => record.turn));
      for (const { item, turn } of records) {
        // A missing card image cannot justify replacing the other saved
        // images in the same reply with a potentially truncated snapshot.
        if (imageTurns.has(turn) || (item.media?.length && !item.html.includes('data-export-gap='))) pageCandidates.delete(item.id);
      }
    }
    const renderedTurns = new Set(records.filter(record => record.fromPage).map(record => record.turn));
    if (records.some(record => record.generated && renderedTurns.has(record.turn))) {
      // Tool images can repeat media inside a rendered answer in the SAME
      // user turn. Images from other turns have separate, explicit API records
      // and do not prevent using an exactly identified page answer here.
      fallback('Rendered cards with generated-image messages need collection from the page.', {
        version: 1, reason: 'rendered-generated-image-mix',
        renderedAnswers: records.filter(record => record.fromPage).length,
        generatedImageMessages: records.filter(record => record.generated).length
      });
    }
    const generatedImages = new Map();
    const positions = new Map();
    for (const { item, generated, turn, pathIndex } of records) {
      if (generated && item.media) {
        if (!generatedImages.has(turn)) generatedImages.set(turn, new Set());
        const kept = generatedImages.get(turn);
        item.media = item.media.filter(image => {
          const pointer = image.source.pointer;
          // Prefer an explicit visible assistant reference within this same
          // response. Never deduplicate across user turns or user attachments.
          if (assistantImages.get(turn)?.has(pointer) || kept.has(pointer)) {
            item.html = item.html.replace(image.placeholder, '');
            return false;
          }
          kept.add(pointer);
          return true;
        });
        if (!item.media.length && !item.htmlWarnings) continue;
      }
      if (item.role === 'assistant' && activityByTurn.has(turn)) { item.activities = activityByTurn.get(turn).activities; activityByTurn.delete(turn); }
      emptyTurns?.get(turn)?.push(item);
      positions.set(item.id, pathIndex);
      messages.push(item);
    }
    for (const group of activityByTurn.values()) {
      const item = { id: group.id, role: 'assistant', activities: group.activities };
      if (rich) item.html = ''; else item[options.outputFormat === 'md' ? 'markdown' : 'text'] = '';
      if (jsonExport) { item.text = ''; item.markdown = ''; }
      if (options.includeTimestamps && Number.isFinite(group.createTime) && group.createTime > 0 && Number.isFinite(new Date(group.createTime * 1000).getTime())) {
        item.createdAt = new Date(group.createTime * 1000).toISOString(); item.messageId = group.id;
      }
      positions.set(item.id, group.index); messages.push(item);
    }
    messages.sort((a, b) => positions.get(a.id) - positions.get(b.id));
    messages.forEach((item, order) => { item.order = order; });
    if (!messages.length) fallback('No supported messages were returned by direct export.');
    return { provider: 'ChatGPT', title: typeof raw.title === 'string' ? raw.title : 'ChatGPT conversation',
      url, exportedAt: new Date().toISOString(), collectionMethod: 'chatgpt-api', componentMessages,
      unavailableCitations: unavailableCitations + referenceWarnings.unavailableCitations, messages };
  }

  // ChatGPT can supply a plain Markdown version alongside the static layout.
  // Only use it for this answer and only when it fills the failed components
  // without removing known body text, links, media, code or other warnings.
  function restoreMarkdown(meta, item, rendered, options) {
    if (!item.html.includes('data-export-gap=')) return;
    const candidates = new Set([meta.model_dil_v2?.fallbackMarkdown]);
    for (const ref of Array.isArray(meta.content_references) ? meta.content_references : []) {
      if (ref?.type === 'dil') candidates.add(ref.model_dil_v2?.fallbackMarkdown);
    }
    const texts = [...candidates].filter(value => typeof value === 'string' && value.trim());
    if (texts.length !== 1) return;
    const source = texts[0];
    if (source.length > maxOutputCharacters || /[\u0001\u0002\uE200-\uE202]|<\/?[a-z][\w-]*(?:[\s/>])|\{[#@:]|__dil\b/i.test(source)) return;
    let replacementFailed = false;
    const replacement = window.ChatArchiveMarkdown.render(source, {
      includeLinks: options.includeLinks !== false, includeImages: options.includeAssistantImages !== false,
      allowComponents: false, warn: () => { replacementFailed = true; }
    });
    if (replacementFailed) return;
    if (item.htmlWarnings.UNSUPPORTED_COMPONENT && Object.keys(item.htmlWarnings).length === 1 &&
        !rendered.images.length && !replacement.images.length && !rendered.unavailableCitations &&
        !/<(?:img|code|a|table)\b|data-export-icon/i.test(item.html) && fillsReferenceGaps(item, replacement, 'UNSUPPORTED_COMPONENT')) {
      item.html = replacement.html;
      delete item.componentIssues;
      delete item.htmlWarnings;
    } else patchLayout(item, replacement);
  }

  // Inspect generated markup in an isolated document. The template keeps
  // images inert, and the fragment never enters the conversation or export.
  function inspectionFragment(html) {
    const parsed = new DOMParser().parseFromString(
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><body><template>${html}</template>`,
      'text/html');
    return parsed.body.firstElementChild.content;
  }

  // A saved layout can contain working links, code or pictures next to a new
  // widget. Match gaps against a second representation of this exact answer.
  // Only insert plain text and image slots. Never copy markup or replace a
  // working element with the alternate version.
  function patchLayout(item, alternate, fromPage = false) {
    if (!item.html?.includes('data-export-gap=') || !item.htmlWarnings || alternate.htmlWarnings ||
        typeof document === 'undefined' || alternate.html.length > maxOutputCharacters) return false;
    const parse = html => {
      const body = inspectionFragment(html);
      if (/[\u0001\u0002\uE200-\uE202]/.test(body.textContent)) return null;
      body.querySelectorAll('[data-export-icon]').forEach(node => node.remove());
      body.querySelectorAll('p,div,li,br').forEach(node => node.append(' '));
      return body;
    };
    const saved = parse(item.html), other = parse(alternate.html);
    if (!saved || !other || other.querySelector('.export-unavailable')) return false;
    const images = fromPage ? [] : alternate.images || [];
    if (fromPage) {
      for (const node of other.querySelectorAll('figure[data-export-media]')) {
        const img = node.querySelector('img'), url = img?.getAttribute('src') || '';
        if (!/^data:image\/(?:png|webp|jpeg|gif);base64,/i.test(url)) return false;
        images.push({ source: { url }, alt: img.alt });
        node.replaceWith('\u0002');
      }
    } else {
      for (const node of other.querySelectorAll('[data-export-image]')) node.replaceWith('\u0002');
    }
    const notices = [...saved.querySelectorAll('[data-export-gap]')];
    const slots = [], missing = [];
    for (const node of saved.querySelectorAll('[data-export-gap],[data-export-image]')) {
      if (node.dataset.exportGap === 'UNSUPPORTED_COMPONENT') {
        missing.push(node);
        node.replaceWith('\u0001');
      } else {
        slots.push(node);
        node.replaceWith(images.length ? '\u0002' : '');
      }
    }
    // Plain fallback Markdown sometimes omits galleries entirely. In that
    // case it can still fill text gaps, but cannot resolve any image.
    if (images.length && images.length !== slots.length) return false;
    const plain = body => body.textContent.replace(/\s+/g, ' ').trim().replace(/ *([\u0001\u0002]) */g, '$1');
    const target = plain(other), pattern = plain(saved);
    const segments = pattern.split(/\u0001+/);
    const runs = pattern.match(/\u0001+/g) || [];
    const inserts = new Map();
    if (/\[(?:Unsupported component|Image unavailable)\]/.test(target) ||
        !target.startsWith(segments[0]) || !target.endsWith(segments.at(-1))) return false;
    if (!runs.length && pattern !== target) return false;
    let cursor = segments[0].length, index = 0;
    for (let i = 0; i < runs.length; i++) {
      const anchor = segments[i + 1];
      const end = i === runs.length - 1 ? target.length - anchor.length : target.indexOf(anchor, cursor);
      if (end < cursor) return false;
      const text = target.slice(cursor, end).trim();
      if (text.includes('\u0002') || (i < runs.length - 1 && target.indexOf(anchor, end + 1) !== -1)) return false;
      if (text) {
        const label = document.createElement('span');
        label.textContent = text;
        for (let n = 0; n < runs[i].length; n++) inserts.set(missing[index + n], n ? '' : ' ' + label.innerHTML + ' ');
      }
      index += runs[i].length;
      cursor = end + anchor.length;
    }
    const additions = [];
    for (const [i, image] of images.entries()) {
      const slot = slots[i];
      if (!slot.dataset.exportGap) {
        const known = item.media?.[Number(slot.dataset.exportImage)]?.source;
        if (!fromPage && known?.url !== image.source.url) return false;
        continue;
      }
      const url = image.source.url;
      if (!url || !/^(?:https?:\/\/|data:image\/(?:png|webp|jpeg|gif);base64,)/i.test(url)) continue;
      addGapImage(item, slot, image, inserts, additions);
    }
    return fillGaps(item, notices, inserts, additions);
  }

  function addGapImage(item, slot, image, inserts, additions) {
    const span = document.createElement('span');
    span.className = 'export-image-placeholder';
    span.dataset.exportImage = (item.media?.length || 0) + additions.length;
    span.textContent = image.alt || 'Image';
    additions.push({ ...image, placeholder: span.outerHTML });
    inserts.set(slot, span.outerHTML);
  }

  function fillGaps(item, notices, inserts, additions, source = item.html) {
    if (!inserts.size) return false;
    let position = 0;
    const html = source.replace(/<span class="export-unavailable" data-export-gap="[A-Z_]+">[^<]*<\/span>/g,
      original => inserts.get(notices[position++]) ?? original);
    if (position !== notices.length || html.length > maxOutputCharacters) return false;
    item.html = html;
    if (additions.length) item.media = [...(item.media || []), ...additions];
    for (const { dataset: { exportGap: code } } of inserts.keys()) {
      if (--item.htmlWarnings[code] === 0) delete item.htmlWarnings[code];
    }
    if (item.componentIssues) item.componentIssues = item.componentIssues.filter(issue => item.htmlWarnings[issue.code]);
    if (!item.componentIssues?.length) delete item.componentIssues;
    if (!item.htmlWarnings.RICH_REFERENCE) delete item.referenceIssues;
    if (!Object.keys(item.htmlWarnings).length) delete item.htmlWarnings;
    return true;
  }


  async function snapshotGaps(item, capture, check) {
    // Rich references are ordinary text in the saved Markdown. Mark only
    // verified gaps for this attempt, never code examples or tag attributes.
    let source = item.html;
    const marker = '[Unsupported reference]';
    const references = item.htmlWarnings?.RICH_REFERENCE;
    if (references && source.split(marker).length === references + 1) {
      const prose = inspectionFragment(source);
      prose.querySelectorAll('code,pre').forEach(node => node.remove());
      if (prose.textContent.split(marker).length === references + 1) {
        source = source.replaceAll(marker, '<span class="export-unavailable" data-export-gap="RICH_REFERENCE">' + marker + '</span>');
      }
    }
    if (!source.includes('data-export-gap=')) return false;
    const fragment = inspectionFragment(source);
    // The visual matcher replaces gaps with markers during comparison.
    // Keep the original elements in source order for the matching results.
    const notices = [...fragment.querySelectorAll('[data-export-gap]')];
    const snapshots = await capture({ id: item.id, role: item.role, fragment }, check);
    check();
    if (!snapshots.size) return false;
    const inserts = new Map(), additions = [];
    for (const [index, url] of snapshots) {
      addGapImage(item, notices[index], { source: { url }, alt: 'ChatGPT component snapshot' }, inserts, additions);
    }
    return fillGaps(item, notices, inserts, additions, source);
  }

  // A mounted answer can be truncated even when its ID matches. For inline
  // references, require the saved surrounding text in order and a visible
  // replacement at each gap. Never trade saved attachments for a partial view.
  function fillsReferenceGaps(item, replacement, code = 'RICH_REFERENCE') {
    if (item.media?.length || replacement.htmlWarnings || typeof document === 'undefined') return false;
    const plain = html => inspectionFragment(html).textContent.replace(/\s+/g, ' ').trim();
    const notice = code === 'RICH_REFERENCE' ? '[Unsupported reference]' : '[Unsupported component]';
    const parts = plain(item.html).split(notice);
    if (parts.length !== item.htmlWarnings[code] + 1) return false;
    // Consecutive lost nodes have no text anchor between them. Only the
    // same-message Markdown version can replace that whole run as one gap.
    const pieces = code === 'UNSUPPORTED_COMPONENT'
      ? parts.filter((part, i) => i === 0 || i === parts.length - 1 || part.trim())
      : parts;
    const page = plain(replacement.html);
    if (!page.startsWith(pieces[0]) ||
        !page.endsWith(pieces.at(-1)) || page.includes(notice) || /[\uE200-\uE202]/.test(page)) return false;
    let end = pieces[0].length;
    for (let i = 1; i < pieces.length; i++) {
      const start = i === pieces.length - 1 ? page.length - pieces[i].length : page.indexOf(pieces[i], end);
      if (start <= end || !page.slice(end, start).trim()) return false;
      end = start + pieces[i].length;
    }
    return true;
  }

  function extendsSavedResponse(item, replacement) {
    if (replacement.htmlWarnings || typeof document === 'undefined') return false;
    const plain = fragment => {
      fragment.querySelectorAll('p,div,br,li').forEach(node => node.append(' '));
      return fragment.textContent.replace(/\s+/g, ' ').trim();
    };
    const saved = item.responseStatus?.hasContent === false ? '' : plain(inspectionFragment(item.html));
    const fragment = inspectionFragment(replacement.html);
    const page = plain(fragment);
    // An image-only reply has no textContent. Only accept media embedded by
    // the page extractor, never an icon or a replacement for saved text.
    if (!page && item.responseStatus?.hasContent === false) {
      return !!fragment.querySelector('figure[data-export-media] img[src^="data:image/"]');
    }
    return page.length > saved.length && page.startsWith(saved) && !/[\uE200-\uE202]/.test(page);
  }

  // The API already supplied a safe, complete sequence with local notices.
  // Upgrade only the answers that can be positively matched on the page.
  async function restoreAnswers(data, candidates, readRendered, check) {
    const expected = data.messages.map(({ id, role }) => ({ id, role }));
    const needed = expected.filter(m => candidates.has(m.id)).map(m => m.id);
    if (!needed.length) return;
    let rendered, mismatch;
    try {
      rendered = await readRendered(expected, needed, diagnostic => { mismatch = diagnostic; });
    } catch (error) {
      check();
      if (!error.mediaDiagnostic && !error.componentUnsupported) throw error;
      return;
    }
    check();
    if (mismatch && !['RENDERED_MESSAGE_NOT_LOADED', 'RENDERED_CONTENT_MISMATCH'].includes(mismatch.code)) {
      fallback('The loaded messages do not match the saved conversation. Reload the chat and retry.', mismatch);
    }
    if (!rendered) return;
    let count = 0;
    for (const item of data.messages) {
      if (!candidates.has(item.id)) continue;
      const replacement = rendered.get(item.id);
      if (!replacement) continue;
      if (!item.responseNote && !item.responseStatus && replacement.snapshots && item.htmlWarnings &&
          await snapshotGaps(item, replacement.snapshots, check)) {
        count++;
        continue;
      }
      if (item.componentIssues?.length && !item.responseNote && !item.responseStatus) {
        if (replacement.html?.trim() && patchLayout(item, replacement, true)) { count++; continue; }
        if (item.media?.length) continue;
      }
      if (!replacement.html?.trim()) continue;
      if (item.responseNote || item.responseStatus) {
        if (!extendsSavedResponse(item, replacement)) continue;
        item.responseNote ||= item.responseStatus.state;
        item.responseExtended = true;
        delete item.responseStatus;
      }
      if (item.referenceIssues?.some(issue => !issue.hasLayout) && !fillsReferenceGaps(item, replacement)) continue;
      item.html = replacement.html;
      delete item.referenceIssues;
      delete item.componentIssues;
      delete item.media;
      if (replacement.htmlWarnings) item.htmlWarnings = replacement.htmlWarnings;
      else delete item.htmlWarnings;
      count++;
    }
    if (count) {
      data.collectionMethod = 'chatgpt-api-rendered';
      data.renderedMessages = count;
    }
  }

  async function collect(options, assertCurrent, onProgress = () => {}, onPart, readRendered) {
    const url = location.href, id = conversationId(url);
    if (!id) return { fallback: 'This chat needs collection from the page.' };
    const controller = new AbortController();
    let timedOut = false, interrupted = null, token = null, pageMessages = null, completedData = null;
    const check = () => {
      assertCurrent();
      if (location.href !== url) throw new Error('The conversation changed during export. No file was saved.');
    };
    const monitor = setInterval(() => { try { check(); } catch (error) { interrupted = error; controller.abort(); } }, 100);
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 25000);
    const request = async (path, headers = {}) => {
      check();
      try { return await fetch(new URL(path, url).href, { method: 'GET', credentials: 'include',
        cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { accept: 'application/json', ...headers } }); }
      catch (_) { fallback('Direct export is unavailable.'); }
    };
    try {
      onProgress(5, 'Loading conversation directly');
      const session = await request('/api/auth/session');
      if (session.ok) {
        const data = await readJson(session, 1024 * 1024, check);
        token = typeof data?.accessToken === 'string' ? data.accessToken : typeof data?.access_token === 'string' ? data.access_token : null;
      } else await session.body?.cancel();
      const response = await request(`/backend-api/conversation/${id}`, token ? { authorization: `Bearer ${token}` } : {});
      if (!response.ok) { await response.body?.cancel(); fallback(`Direct export is unavailable (HTTP ${response.status}).`); }
      const raw = await readJson(response, maxResponseBytes, check);
      check();
      const extractor = window.ChatArchiveExtractor, html = options.outputFormat === 'html';
      const nodes = extractor?.nodes({ fromApi: html }) || [];
      const visibleIds = nodes.map(node => {
        // Use the same identities as card recovery. Picking one raw attribute
        // from an ambiguous wrapper could falsely identify a different branch.
        if (html && extractor.sourceIdOf) return extractor.sourceIdOf(node);
        return extractor.sourceIdOf?.(node) || node.getAttribute('data-chatgpt-selection-message-id') || node.getAttribute('data-message-id');
      }).filter(Boolean);
      let data;
      const candidates = html ? new Set() : null, emptyTurns = html ? new Map() : null;
      try {
        data = normalize(raw, url, options, visibleIds, { pageCandidates: candidates, emptyTurns });
        if (candidates?.size && readRendered) {
          clearTimeout(timeout);
          await restoreAnswers(data, candidates, readRendered, check);
        }
        if (html) resolveEmptyTurns(data, emptyTurns);
      }
      catch (error) {
        if (candidates) throw error;
        if (error.renderedLayout) {
          // Plan with inert placeholders: ordinary messages still use the API,
          // and only rich component answers need an exact matching page node.
          // Their raw component references are not parsed as ordinary Markdown.
          try {
            const needed = [];
            const plan = normalize(raw, url, options, visibleIds, { renderedMessage(messageId) {
              needed.push(messageId); return { html: '<span></span>' };
            } });
            pageMessages = plan.messages.map(({ id, role }) => ({ id, role }));
            if (error.sourceDiagnostic?.reason === 'unsupported-static-component') {
              const position = pageMessages.findIndex(message => message.id === needed[0]);
              if (position >= 0) error.sourceDiagnostic.messagePosition = position + 1;
            }
            if (readRendered) {
              clearTimeout(timeout); // Page media loading has its own deadline.
              let matchFailure = null;
              const rendered = await readRendered(pageMessages, needed, diagnostic => { matchFailure = diagnostic; });
              check();
              if (rendered) {
                data = normalize(raw, url, options, visibleIds, { renderedMessage: messageId => rendered.get(messageId) });
                data.collectionMethod = 'chatgpt-api-rendered';
                data.renderedMessages = needed.length;
              } else {
                const diagnostic = matchFailure || { version: 1, reason: 'rendered-message-match-failed', code: 'RENDERED_MATCH_UNAVAILABLE',
                  expectedMessages: pageMessages.length, requiredRenderedMessages: needed.length };
                error.sourceDiagnostic = error.sourceDiagnostic ? { ...error.sourceDiagnostic, renderedMatch: diagnostic } : diagnostic;
                const explanations = {
                  RENDERED_MESSAGE_NOT_LOADED: `Message ${diagnostic.missingMessagePositions?.[0] || '?'} contains content that could not be reconstructed from saved data and is not loaded on the page. Open that answer in the chat, then retry.`,
                  RENDERED_ID_AMBIGUOUS: 'A loaded answer has conflicting message identifiers. Its card or diagram could not be safely matched.',
                  RENDERED_BRANCH_MISMATCH: 'The loaded answers changed during export. Retry after the chat finishes loading.',
                  RENDERED_ORDER_MISMATCH: 'Loaded answers are duplicated or out of order. Reload the chat, then retry.',
                  RENDERED_ROLE_MISMATCH: 'A loaded answer could not be matched to its author. Reload the chat, then retry.',
                  RENDERED_CONTENT_MISMATCH: 'A required card or diagram disappeared or contained no exportable content. Open that answer, then retry.'
                };
                error.message = explanations[diagnostic.code] || 'A card image or layout could not be reconstructed from saved data and could not be matched to loaded page content.';
              }
            }
          } catch (reason) {
            if (!(reason instanceof PageFallback)) throw reason;
            if (error.sourceDiagnostic && reason.sourceDiagnostic) error.sourceDiagnostic.renderedPlan = reason.sourceDiagnostic;
            pageMessages = null;
          }
        }
        if (!data) throw error;
      }
      if (['html', 'pdf'].includes(options.outputFormat)) {
        clearTimeout(timeout); // Media has its own bounded per-image deadline.
        const resolvePointer = async (pointer, messageId) => {
          const match = pointer.match(/^(file-service|sediment):\/\/([\w-]+)$/);
          const sandbox = pointer.match(/^sandbox:(\/mnt\/data\/[^\r\n]+)$/);
          if (!match && !sandbox) { const error = new Error('Unsupported image pointer.'); error.imageDiagnostic = { code: 'IMAGE_REFERENCE_UNSUPPORTED' }; throw error; }
          const path = sandbox
            ? `/backend-api/conversation/${id}/interpreter/download?${new URLSearchParams({ message_id: messageId, sandbox_path: sandbox[1], download_intent: 'true' })}`
            : match[1] === 'sediment' ? `/backend-api/conversation/${id}/attachment/${match[2]}/download` : `/backend-api/files/${match[2]}/download`;
          const referenceController = new AbortController();
          const abortReference = () => referenceController.abort();
          controller.signal.addEventListener('abort', abortReference, { once: true });
          if (controller.signal.aborted) abortReference();
          let referenceTimedOut = false, requestStage = 'request';
          const deadline = setTimeout(() => { referenceTimedOut = true; referenceController.abort(); }, 60000);
          try {
            check();
            const response = await fetch(new URL(path, url).href, { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error',
              signal: referenceController.signal, headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
            requestStage = 'headers';
            if (!response.ok) { await response.body?.cancel(); const error = new Error('Image download reference unavailable.'); error.imageDiagnostic = { code: 'IMAGE_REFERENCE_UNAVAILABLE', httpStatus: response.status }; throw error; }
            requestStage = 'metadata';
            const metadata = await readJson(response, 1024 * 1024, check);
            if (typeof metadata.download_url !== 'string') throw new Error('Image download reference missing.');
            return metadata.download_url;
          } catch (error) {
            check();
            const failure = new Error('Image download reference unavailable.');
            failure.imageDiagnostic = error.imageDiagnostic || { code: controller.signal.aborted ? 'IMAGE_ABORTED' : referenceTimedOut ? 'IMAGE_TIMEOUT' : requestStage === 'request' ? 'IMAGE_NETWORK_ERROR' : 'IMAGE_REFERENCE_UNAVAILABLE' };
            failure.imageDiagnostic.requestStage = requestStage;
            throw failure;
          } finally { clearTimeout(deadline); controller.signal.removeEventListener('abort', abortReference); referenceController.abort(); }
        };
        await window.ChatArchiveApiMedia.embed(data, { resolvePointer, signal: controller.signal, token, check, onProgress, onPart,
          warn: candidates ? addIssue : null });
      }
      completedData = data;
      check();
      onProgress(96, 'Conversation loaded directly', data.multipart?.messages || data.messages.length);
      return { data };
    } catch (error) {
      try { check(); }
      catch (current) {
        if (current.exportStopped && error.partialRecoveryFailed) throw error;
        if (current.exportStopped && error.exportStopped) throw error;
        if (current.exportStopped && completedData) current.partialData = completedData;
        throw current;
      }
      if (interrupted) throw interrupted;
      if (timedOut) return { fallback: 'Direct export timed out.' };
      if (error instanceof PageFallback) return { fallback: error.message, sourceDiagnostic: error.sourceDiagnostic || null, pageMessages };
      throw error;
    } finally { token = null; clearTimeout(timeout); clearInterval(monitor); controller.abort(); }
  }

  window.ChatArchiveApi = { eligible, collect, normalize, conversationId, readJson };
})();

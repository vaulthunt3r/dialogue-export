(function () {
  if (globalThis.ChatArchiveMarkdown) return;
  const parser = globalThis.markdownit({ html: false, linkify: false, typographer: false, breaks: false, maxNesting: 64 });
  const escape = parser.utils.escapeHtml;
  // Only our generated slots can bypass Markdown escaping. Conversation text
  // and evaluated values can never create a slot: the delimiter is rejected.
  const slotPattern = /^<\u0001CAE(\d+)\u0002>/;
  parser.inline.ruler.before('text', 'archive_slot', (state, silent) => {
    const match = state.src.slice(state.pos).match(slotPattern);
    if (!match || !state.env.slots || !Object.hasOwn(state.env.slots, match[1])) return false;
    if (!silent) { const token = state.push('archive_slot', '', 0); token.content = state.env.slots[match[1]]; }
    state.pos += match[0].length; return true;
  });
  parser.renderer.rules.archive_slot = (tokens, index) => tokens[index].content;
  parser.block.ruler.before('code', 'archive_slot_block', (state, start, end, silent) => {
    const from = state.bMarks[start] + state.tShift[start];
    const line = state.src.slice(from, state.eMarks[start]).trim();
    const match = line.match(slotPattern);
    if (!match || match[0] !== line || !state.env.slots || !Object.hasOwn(state.env.slots, match[1])) return false;
    if (!silent) { const token = state.push('archive_slot', '', 0); token.block = true; token.content = state.env.slots[match[1]]; state.line = start + 1; }
    return true;
  });
  function referenceIds(object) {
    const refs = Array.isArray(object?.refs) ? object.refs : [];
    return refs.map(ref => typeof ref === 'string' ? ref : Number.isInteger(ref?.turn_index) && Number.isInteger(ref?.ref_index)
      && /^(search|view|news|image|file)$/.test(ref.ref_type || ref.type || 'search')
      ? `turn${ref.turn_index}${ref.ref_type || ref.type || 'search'}${ref.ref_index}` : null).filter(Boolean);
  }
  function referenceImageUrl(image, allowUrl = false, absoluteOnly = false) {
    const urls = [image.content_url, image.original_content_url, image.thumbnail_url, image.image_url,
      ...(allowUrl ? [image.url] : [])].filter(value => typeof value === 'string' && value.trim() && (!absoluteOnly || /^https?:\/\//i.test(value)));
    // The saved result can name both an original third-party image and the
    // OpenAI preview used by ChatGPT. Prefer that exact saved preview: the
    // original host may prohibit page fetches even while the preview works.
    // Never construct a proxy URL or use a source-page URL from image_group.
    return urls.find(value => {
      try {
        const url = new URL(value);
        return url.origin === 'https://images.openai.com' && !url.username && !url.password &&
          /^\/(?:static-rsc-\d+\/|thumbnails\/)/.test(url.pathname);
      } catch (_) { return false; }
    }) || urls[0];
  }
  // Describe only image-reference structure when resolution fails. Never emit
  // queries, titles, URLs, IDs, arbitrary field names or unrelated metadata.
  function imageReferenceDiagnostic(env, query) {
    const fields = new Set('type images image image_result image_results image_search_results image_search_query query queries prompt_text alt title url href content_url original_content_url thumbnail_url image_url asset_pointer file_id result results items refs matched_text safe_urls async_image async_images image_references search_results model_dil_v2 code constants appData opGenui componentResults state is_loading'.split(' '));
    const types = new Set('image images image_v2 image_group image_gen async_image image_search webpage webpages grouped_webpages entity file dil'.split(' '));
    let remaining = 160, truncated = false;
    const describe = (value, depth = 0, key = '') => {
      if (remaining-- <= 0) { truncated = true; return { type: 'omitted' }; }
      if (value === null) return { type: 'null' };
      if (Array.isArray(value)) {
        const sample = value.slice(0, 4), limited = depth >= 5;
        if (limited || value.length > sample.length) truncated = true;
        const items = [];
        if (!limited) for (const item of sample) {
          if (remaining <= 0) { truncated = true; break; }
          items.push(describe(item, depth + 1));
        }
        return { type: 'array', length: value.length, ...(limited ? {} : { items }) };
      }
      if (typeof value === 'object') {
        const keys = Object.keys(value), known = keys.filter(name => fields.has(name));
        if (depth >= 5) { truncated = true; return { type: 'object', fieldCount: keys.length }; }
        const descriptions = {};
        for (const name of known) {
          if (remaining <= 0) { truncated = true; break; }
          descriptions[name] = describe(value[name], depth + 1, name);
        }
        return { type: 'object', otherFields: keys.length - known.length, fields: descriptions };
      }
      if (typeof value !== 'string') return { type: ['number', 'boolean', 'undefined'].includes(typeof value) ? typeof value : 'other' };
      const result = { type: 'string' };
      if (key === 'type') result.category = types.has(value) ? value : 'other';
      if (['query', 'image_search_query', 'prompt_text', 'title', 'alt'].includes(key)) {
        result.matchesQuery = value === query;
        result.matchesTrimmedQuery = typeof query === 'string' && value.trim() === query.trim();
      }
      if (['url', 'href', 'content_url', 'original_content_url', 'thumbnail_url', 'image_url', 'asset_pointer'].includes(key)) {
        result.referenceKind = /^https?:\/\//i.test(value) ? 'http' : /^(file-service|sediment):\/\//.test(value) ? 'file' : value.startsWith('data:image/') ? 'data-image' : 'other';
      }
      return result;
    };
    const references = describe(env.references);
    const metadata = Object.fromEntries(Object.entries(env.metadata || {}).filter(([name]) => fields.has(name)));
    return { version: 1, references, metadata: describe(metadata), truncated };
  }
  function imageBundles(env) {
    if (env.bundles) return env.bundles;
    const bundles = new Set([env.metadata?.model_dil_v2,
      ...env.references.filter(ref => ref?.type === 'dil').map(ref => ref.model_dil_v2)].filter(Boolean));
    env.bundles = bundles.size <= 64 ? bundles : [];
    return env.bundles;
  }

  function resolutionKey(results, id) {
    if (!Object.hasOwn(results, id) && id.startsWith('[')) {
      try {
        const ids = JSON.parse(id);
        if (Array.isArray(ids) && ids.length === 1 && typeof ids[0] === 'string') return ids[0];
      } catch (_) {}
    }
    return id;
  }

  function imageData(entry) {
    return entry?.image_result ?? (entry?.image && typeof entry.image === 'object' ? entry.image : entry);
  }
  function readyImageResult(result, recover) {
    const state = result?.state;
    return Array.isArray(state?.images) && state.images.length > 0 &&
      (state.is_loading === false || (recover && state.is_loading === undefined)) &&
      (!result.status || result.status === 'resolved');
  }
  // An explicit resolution ID belongs to this answer. Do not pick an image
  // by position or infer a search result from an alt label or a source page.
  function resolvedImages(name, id, env, failure) {
    if (typeof id !== 'string' || !id) failure('IMAGE_REFERENCE_NOT_FOUND');
    let found;
    for (const bundle of imageBundles(env)) {
      const results = bundle.appData?.opGenui?.componentResults;
      if (!results || typeof results !== 'object' || Array.isArray(results)) continue;
      const key = resolutionKey(results, id);
      if (!Object.hasOwn(results, key)) continue;
      const result = results[key], images = result?.state?.images;
      if (result?.componentName !== name || !readyImageResult(result, true) ||
          (name === 'AsyncImage' && images.length !== 1)) failure('IMAGE_REFERENCE_NOT_FOUND');
      if (found && found.length !== images.length) failure('IMAGE_REFERENCE_AMBIGUOUS');
      found ||= images.map(() => new Set());
      images.forEach((entry, i) => {
        const url = entry && referenceImageUrl(imageData(entry), false, true);
        if (url) found[i].add(url);
      });
    }
    if (!found) failure('IMAGE_REFERENCE_NOT_FOUND');
    return found;
  }
  function imageKey(value) {
    if (typeof value === 'string' && /^[\w.:-]+$/.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value)) return value;
    if (Number.isInteger(value?.turn_index) && Number.isInteger(value.ref_index) &&
        (value.ref_type || value.type || 'image') === 'image') return 'turn' + value.turn_index + 'image' + value.ref_index;
    return null;
  }
  function imageRef(entry) {
    return entry?.ref_id ?? entry?.image_ref_id ?? entry?.refId ?? entry?.imageRef ?? entry?.image_ref ?? entry?.ref;
  }
  function entryId(entry) {
    return imageKey(imageRef(entry) ?? entry);
  }
  function imageKeys(value) {
    if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'string') value = value[0];
    if (typeof value === 'string') value = value.trim();
    if (typeof value === 'string' && value.startsWith('[')) {
      try { value = JSON.parse(value); } catch (_) { return []; }
    }
    if (typeof value === 'string' && /^turn\d+image\d+(?:[,\s]+turn\d+image\d+)+$/.test(value)) value = value.split(/[,\s]+/);
    return (Array.isArray(value) ? value : [value]).map(entryId);
  }
  // Only explicit per-image identifiers, exact queries or an exact ordered
  // component binding establish identity. Never zip two unrelated arrays.
  function savedImages(env) {
    if (env.savedImages) return env.savedImages;
    const byId = new Map(), byQuery = new Map(), galleries = new Map(), variants = new Map();
    function imageUrl(image, allowUrl = false) {
      const url = referenceImageUrl(image, allowUrl, true);
      if (url) {
        for (const alias of [image.original_content_url, image.content_url, image.thumbnail_url, image.image_url]) {
          if (typeof alias === 'string' && alias !== url && /^https?:\/\//i.test(alias)) add(variants, url, alias);
        }
      }
      return url;
    }
    function add(map, key, url) {
      if (!key || !url) return;
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(url);
    }
    // Bind a complete saved gallery only to that same ordered list. This
    // also covers results with an encoded array as their resolution key.
    function gallery(refs, entries) {
      if (!refs || !entries.length) return;
      const ids = imageKeys(refs);
      if (!ids.length || ids.some(id => !id)) return;
      const key = JSON.stringify(ids);
      if (!galleries.has(key)) galleries.set(key, ids.map(() => new Set()));
      const slots = galleries.get(key);
      const positions = new Map(ids.map((id, i) => [id, i]));
      const aligned = ids.length === entries.length;
      entries.forEach((entry, i) => {
        const image = imageData(entry);
        const url = image && imageUrl(image);
        if (!url) return;
        // The server may return the entries in a different order. An exact
        // reference on the picture takes priority over its position.
        const ref = entryId(entry) || entryId(image);
        if (aligned && ref === ids[i]) slots[i].add(url);
        else if (ref && positions.has(ref) && positions.size === ids.length) slots[positions.get(ref)].add(url);
        else if (aligned && (!ref || !/^turn\d+image\d+$/.test(ref))) slots[i].add(url);
      });
    }
    function index(entries, owner, allowUrl, key = null) {
      const single = entries.length === 1;
      gallery(owner.refs, entries);
      for (const entry of entries) {
        const image = imageData(entry);
        if (!image || typeof image !== 'object' || Array.isArray(image)) continue;
        const url = imageUrl(image, allowUrl && image === entry);
        if (!url) continue;
        if (single) add(byId, key, url);
        for (const obj of new Set([entry, image, ...(single ? [owner] : [])])) {
          add(byId, entryId(obj), url);
          for (const id of [obj.image_id, obj.id]) add(byId, imageKey(id), url);
          const refs = imageKeys(obj.refs);
          if (refs.length === 1) add(byId, refs[0], url);
          for (const q of [obj.image_search_query, obj.search_query, obj.query]) if (typeof q === 'string') add(byQuery, q.trim(), url);
        }
      }
    }
    for (const reference of env.references) {
      if (!['image', 'images', 'image_v2', 'image_group'].includes(reference?.type)) continue;
      const entries = [reference.images, reference.image_results, reference.image_search_results, reference.items]
        .find(list => Array.isArray(list) && list.length);
      index(entries || [reference], reference, reference.type !== 'image_group' && entries === reference.images && !!entries);
    }
    for (const bundle of imageBundles(env)) {
      const results = bundle.appData?.opGenui?.componentResults;
      if (!results || typeof results !== 'object' || Array.isArray(results)) continue;
      const ready = result => ['AsyncImage', 'AsyncImageGroup'].includes(result?.componentName) && readyImageResult(result, true);
      for (const [id, result] of Object.entries(results)) {
        if (!ready(result)) continue;
        index(result.state.images, result.state, false, imageKey(id));
        if (result.componentName === 'AsyncImageGroup') {
          gallery(result.refs ?? result.props?.refs, result.state.images);
          if (id.startsWith('[')) gallery(id, result.state.images);
        }
      }
      for (const binding of window.ChatArchiveComponents.imageBindings(bundle, true)) {
        const id = resolutionKey(results, binding.id);
        if (Object.hasOwn(results, id)) {
          const result = results[id];
          if (ready(result) && result.componentName === 'AsyncImageGroup') gallery(binding.refs, result.state.images);
        } else if (id.startsWith('[')) {
          // A group can point at one result per slot instead of one shared
          // result. Keep holes so a missing picture never shifts its neighbors.
          const ids = imageKeys(id);
          if (ids.length !== imageKeys(binding.refs).length) continue;
          gallery(binding.refs, ids.map(key => {
            const result = key && Object.hasOwn(results, key) && results[key];
            return ready(result) && result.state.images.length === 1 ? result.state.images[0] : null;
          }));
        }
      }
    }
    return env.savedImages = { byId, byQuery, galleries, variants };
  }
  function uniqueImage(choices, saved, failure) {
    if (!choices?.size || choices.has(null)) failure('IMAGE_REFERENCE_NOT_FOUND');
    if (choices.size === 1) return choices.values().next().value;
    // Collapse only URLs explicitly paired on the very same saved image.
    // Similar paths, dimensions or search terms are not proof of identity.
    const urls = [...choices];
    const originals = urls.filter(url => {
      const aliases = saved?.variants.get(url);
      return aliases && aliases.size >= urls.length - 1 && urls.every(other => url === other || aliases.has(other));
    });
    if (originals.length !== 1) failure('IMAGE_REFERENCE_AMBIGUOUS');
    return originals[0];
  }
  function figure(source, attrs, env) {
    const alt = typeof attrs.alt === 'string' ? attrs.alt : 'Image';
    const placeholder = `<span class="export-image-placeholder" data-export-image="${env.images.length}">${escape(alt)}</span>`;
    env.images.push({ source, alt, placeholder });
    let style = 'min-width:0;max-width:100%;margin:0';
    if (typeof attrs.maxWidth === 'string' && /^\d{1,4}px$/.test(attrs.maxWidth)) style += `;width:${attrs.maxWidth}`;
    return `<figure class="export-api-figure" style="${style}">${placeholder}</figure>`;
  }
  function componentReference(name, attrs, env) {
    const failure = code => {
      const error = new window.ChatArchiveComponents.Unsupported(code);
      if (env.warn && typeof attrs.alt === 'string') error.imageLabel = attrs.alt;
      if (!env.warn && name === 'AsyncImage' && ['IMAGE_REFERENCE_NOT_FOUND', 'IMAGE_REFERENCE_AMBIGUOUS'].includes(code)) {
        error.imageReferenceDiagnostic = imageReferenceDiagnostic(env, attrs.query);
      }
      throw error;
    };
    const references = env.references || [], safeUrl = value => typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;
    if (name === 'Entity') {
      if (typeof attrs.value !== 'string') failure('ENTITY_VALUE_INVALID');
      const ref = references.find(ref => ref?.type === 'entity' && (ref.name || ref.entity_data?.name) === attrs.value);
      const url = safeUrl(ref?.url || ref?.entity_data?.website_url);
      return url && env.includeLinks ? `<a href="${escape(url)}" rel="noopener noreferrer">${escape(attrs.value)}</a>` : escape(attrs.value);
    }
    if (name === 'Cite') {
      if (!env.includeLinks) return '';
      // Saved answers use both a single ref="..." and refs={...}.
      // Keep an explicitly supplied refs value authoritative, including errors.
      const refs = Object.hasOwn(attrs, 'refs') ? attrs.refs : attrs.ref;
      const ids = Array.isArray(refs) ? refs : [refs];
      if (!ids.length || ids.length > 64 || ids.some(id => typeof id !== 'string')) failure('CITATION_REFS_INVALID');
      const urls = new Map(); let missing = false;
      for (const id of ids) {
        let found = false;
        for (const ref of references) {
          if (!['webpage', 'webpages', 'grouped_webpages', 'navlist'].includes(ref?.type)) continue;
          const groupMatch = referenceIds(ref).includes(id) || String(ref.matched_text || '').match(/turn\d+(?:search|view|news)\d+/g)?.includes(id);
          const items = [...(Array.isArray(ref.items) ? ref.items : []), ...(Array.isArray(ref.fallback_items) ? ref.fallback_items : [])];
          for (const item of items) {
            const itemIds = referenceIds(item), url = safeUrl(item?.url || item?.href);
            if (!url || !(itemIds.includes(id) || (!itemIds.length && groupMatch))) continue;
            found = true; urls.set(url, item.title || item.name || item.attribution || url);
          }
          if (!items.length && groupMatch) for (const url of Array.isArray(ref.safe_urls) ? ref.safe_urls : []) if (safeUrl(url)) { found = true; urls.set(url, url); }
        }
        if (!found) missing = true;
      }
      if (missing) env.unavailableCitations++;
      const links = [...urls].map(([url, label]) => `<a href="${escape(url)}" rel="noopener noreferrer">${escape(label)}</a>`);
      if (missing) links.push('<span class="export-unavailable-reference">Source link unavailable</span>');
      return `<span class="export-citations"> (${links.join('; ')})</span>`;
    }
    if (!env.includeImages) return '';
    function missingImage(error, detail) {
      env.warn(error.componentCode, true, () => ({ component: name, phase: 'reference', code: error.componentCode, ...detail }));
      return `<span class="export-unavailable" data-export-gap="${error.componentCode}">[Image unavailable]</span>`;
    }
    if (env.warn && (Object.hasOwn(attrs, '__resolutionId') || Object.hasOwn(attrs, 'resolutionId'))) {
      const id = Object.hasOwn(attrs, '__resolutionId') ? attrs.__resolutionId : attrs.resolutionId;
      const choices = resolvedImages(name, id, env, failure);
      return choices.map(slot => {
        try { return figure({ url: uniqueImage(slot, null, failure) }, attrs, env); }
        catch (error) {
          if (name !== 'AsyncImageGroup' || !error.componentUnsupported) throw error;
          return missingImage(error, { binding: 'resolution', slots: choices.length, groupMatches: slot.size });
        }
      }).join('');
    }
    if (name === 'AsyncImageGroup') {
      const useRefs = Object.hasOwn(attrs, 'refs');
      const queries = attrs.query ?? attrs.queries;
      const keys = useRefs ? imageKeys(attrs.refs) : queries;
      if (!Array.isArray(keys) || !keys.length) failure(useRefs ? 'IMAGE_REFERENCE_NOT_FOUND' : 'IMAGE_QUERY_MISSING');
      const saved = useRefs && savedImages(env);
      const gallery = saved && saved.galleries.get(JSON.stringify(keys));
      return keys.map((key, i) => {
        try {
          if (useRefs) {
            // Use a paired query only for the same slot. It can narrow
            // competing IDs but must never override a conflicting reference.
            const ref = Array.isArray(attrs.refs) && attrs.refs[i];
            const query = ref?.image_search_query ?? ref?.query ??
              (Array.isArray(queries) && queries.length === keys.length ? queries[i] : null);
            const byQuery = typeof query === 'string' && saved.byQuery.get(query.trim());
            let choices = gallery?.[i]?.size ? gallery[i] : saved.byId.get(key);
            if (byQuery?.size) {
              if (!choices?.size) choices = byQuery;
              else if (choices.size > 1) {
                const overlap = new Set([...choices].filter(url => byQuery.has(url)));
                if (overlap.size) choices = overlap;
              }
            }
            return figure({ url: uniqueImage(choices, saved, failure) }, attrs, env);
          }
          return componentReference('AsyncImage', { query: key, maxWidth: attrs.maxWidth }, env);
        }
        catch (error) {
          if (!env.warn || !error.componentUnsupported) throw error;
          return missingImage(error, { binding: useRefs ? 'refs' : 'query', slots: keys.length, validKey: !!key,
            groupMatches: gallery?.[i]?.size || 0, referenceMatches: saved?.byId?.get(key)?.size || 0 });
        }
      }).join('');
    }
    let source = attrs.src || attrs.url;
    let query = attrs.query, refId;
    if (env.warn) {
      source ||= attrs.imageUrl || attrs.image_url || attrs.asset_pointer;
      if (typeof source === 'string') {
        if (/^(?:file-service|sediment):\/\/[\w-]+$/.test(source)) return figure({ pointer: source }, attrs, env);
        if (/^(?:sandbox:\/mnt\/data\/[^\r\n]+|data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+)$/.test(source)) return figure({ url: source }, attrs, env);
      }
      const ref = imageRef(attrs) ?? attrs.refs;
      if (ref != null) {
        const keys = imageKeys(ref);
        if (keys.length !== 1 || !keys[0]) failure('IMAGE_REFERENCE_NOT_FOUND');
        refId = keys[0];
      }
      query ??= attrs.searchQuery ?? attrs.image_search_query;
      if (Array.isArray(query) && query.length === 1) query = query[0];
      if (typeof query === 'string') query = query.trim() || undefined;
    }
    let url = safeUrl(source);
    if (!url) {
      if (!refId && typeof query !== 'string') failure('IMAGE_QUERY_MISSING');
      const same = value => typeof value === 'string' && (env.warn ? value.trim() : value) === query;
      const saved = env.warn ? savedImages(env) : null;
      const matches = new Set(refId ? saved.byId.get(refId) : saved?.byQuery.get(query));
      if (!refId) for (const ref of references) {
        if (!['image', 'images', 'image_v2', 'image_group'].includes(ref?.type) || !Array.isArray(ref.images)) continue;
        for (const entry of ref.images) {
          const image = ref.type === 'image_group' ? entry?.image_result ?? entry : entry;
          if (!image || typeof image !== 'object' || Array.isArray(image)) continue;
          const exact = same(entry.image_search_query) || same(image.query) || same(image.title) ||
            (ref.images.length === 1 && (same(ref.query) || same(ref.prompt_text) || same(ref.alt)));
          if (!exact) continue;
          // In a grouped result, `url` can be the source page, not image bytes.
          const candidate = safeUrl(referenceImageUrl(image, ref.type !== 'image_group', true));
          if (candidate) matches.add(candidate);
        }
      }
      // Newer saved answers put search-image results in DIL appData, either on
      // message metadata or on its `dil` reference. safe_urls alone cannot tell
      // an image from its source page or associate it with a particular card.
      if (!refId && !env.dilImages) {
        env.dilImages = new Map();
        for (const bundle of imageBundles(env)) {
          const results = bundle.appData?.opGenui?.componentResults;
          if (!results || typeof results !== 'object' || Array.isArray(results)) continue;
          for (const binding of window.ChatArchiveComponents.imageBindings(bundle)) {
            const key = env.warn ? binding.query.trim() : binding.query;
            if (!env.dilImages.has(key)) env.dilImages.set(key, new Set());
            const candidates = env.dilImages.get(key);
            const id = resolutionKey(results, binding.id);
            const result = Object.hasOwn(results, id) ? results[id] : null;
            const images = result?.state?.images;
            if (result?.componentName !== 'AsyncImage' || !readyImageResult(result, !!env.warn) ||
                images.length !== 1) { candidates.add(null); continue; }
            const candidate = images[0] && safeUrl(referenceImageUrl(images[0].image_result ?? images[0], false, true));
            candidates.add(candidate || null);
          }
        }
      }
      if (!refId) for (const candidate of env.dilImages.get(query) || []) matches.add(candidate);
      url = uniqueImage(matches, saved, failure);
    }
    return figure({ url }, attrs, env);
  }
  function renderComponent(node, env) {
    const components = window.ChatArchiveComponents;
    const slotStart = env.slots.length, charactersStart = env.slotCharacters;
    // Recover at the smallest failed node. Discard any image slots created
    // while rendering that node so discarded content never triggers a fetch.
    function renderNode(child, scope, limits) {
      const imageStart = env.images.length;
      try { return components.render(child, context, scope, limits); }
      catch (error) {
        // Never reset an exhausted budget inside a loop. Unwind the whole
        // card and retain only the other blocks of this answer.
        const exceeded = error instanceof components.RenderLimit;
        if (!env.warn || (exceeded ? limits !== undefined : !error.componentUnsupported)) throw error;
        env.images.length = imageStart;
        const code = exceeded ? 'COMPONENT_LIMIT' : error.componentDiagnostic?.code || 'UNSUPPORTED_COMPONENT';
        const diagnostic = error.componentDiagnostic;
        env.warn(code, true, diagnostic && (() => {
          const { component, phase, attribute, attributes } = diagnostic;
          return { component, phase, code, ...(attribute ? { attribute } : {}),
            ...(attributes?.length ? { fields: attributes.slice(0, 12).map(a => a.name) } : {}) };
        }));
        const text = ['AsyncImage', 'AsyncImageGroup'].includes(child.name)
          ? 'Image unavailable' + (error.imageLabel ? ' · ' + escape(error.imageLabel) : '')
          : child.name === 'Cite' ? 'Source link unavailable' : 'Unsupported component';
        const gap = /^(?:UNSUPPORTED_COMPONENT|IMAGE_REFERENCE_(?:NOT_FOUND|AMBIGUOUS)|IMAGE_QUERY_MISSING)$/.test(code)
          ? ` data-export-gap="${code}"` : '';
        return { html: `<span class="export-unavailable"${gap}>[${text}]</span>`, inline: true };
      }
    }
    const context = {
      recover: !!env.warn,
      includeImages: env.includeImages,
      link(href, label) {
        if (!env.includeLinks || typeof href !== 'string' || !/^https?:\/\//i.test(href)) return label;
        try {
          const url = new URL(href);
          if (!url.username && !url.password) return `<a href="${escape(url.href)}" rel="noopener noreferrer">${label}</a>`;
        } catch (_) {}
        return label;
      },
      svg(source) {
        const url = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(source)));
        const placeholder = `<span class="export-image-placeholder" data-export-image="${env.images.length}">Diagram</span>`;
        env.images.push({ source: { url }, alt: 'Diagram', placeholder });
        return `<figure class="export-api-figure" style="min-width:0;max-width:100%;margin:0">${placeholder}</figure>`;
      },
      reference: (name, attrs) => componentReference(name, attrs, env),
      sequence(nodes, scope, limits, inlineOnly = false) {
        scope = Object.assign(Object.create(null), scope);
        let source = '';
        for (const node of nodes) {
          if (node.type === 'text') {
            limits.textCharacters = (limits.textCharacters || 0) + node.value.length;
            if (limits.textCharacters > 16 * 1024 * 1024) throw new components.RenderLimit();
            // Dedent layout-source indentation; relative Markdown list/code
            // indentation remains intact, and fenced examples remain literal.
            const lines = node.value.split('\n');
            const indents = lines.slice(1).filter(line => line.trim()).map(line => line.match(/^[ \t]*/)[0].length);
            const indent = indents.length ? indents.reduce((a, b) => Math.min(a, b)) : 0;
            source += lines.map((line, index) => index === 0 ? line : line.slice(Math.min(indent, line.match(/^[ \t]*/)[0].length))).join('\n');
          } else {
            const rendered = renderNode(node, scope, limits);
            if (!rendered.html) continue;
            env.slotCharacters += rendered.html.length;
            if (env.slotCharacters > 16 * 1024 * 1024) throw new components.RenderLimit();
            const index = env.slots.push(rendered.html) - 1, marker = `<\u0001CAE${index}\u0002>`;
            source += rendered.inline ? marker : `\n\n${marker}\n\n`;
          }
        }
        return inlineOnly ? parser.renderInline(source.trim(), env) : parser.render(source, env);
      }
    };
    env.componentCount++;
    try { return renderNode(node).html; }
    finally { env.slots.length = slotStart; env.slotCharacters = charactersStart; }
  }
  parser.inline.ruler.before('html_inline', 'archive_component', (state, silent) => {
    const components = window.ChatArchiveComponents;
    if (!state.env.allowComponents || !components?.starts(state.src, state.pos, !!state.env.warn)) return false;
    const parsed = components.read(state.src, state.pos, !!state.env.warn);
    if (!silent) { const token = state.push('archive_slot', '', 0); token.content = renderComponent(parsed.node, state.env); }
    state.pos = parsed.end; return true;
  });
  parser.block.ruler.before('fence', 'archive_component_block', (state, start, end, silent) => {
    const components = window.ChatArchiveComponents, from = state.bMarks[start] + state.tShift[start];
    if (!state.env.allowComponents || state.sCount[start] - state.blkIndent >= 4 || !components?.starts(state.src, from, !!state.env.warn)) return false;
    const parsed = components.read(state.src, from, !!state.env.warn);
    // The inline rule handles components followed by prose on the same line.
    const lineEnd = state.src.indexOf('\n', parsed.end);
    if (state.src.slice(parsed.end, lineEnd < 0 ? state.src.length : lineEnd).trim()) return false;
    if (!silent) {
      const token = state.push('archive_slot', '', 0); token.block = true; token.content = renderComponent(parsed.node, state.env);
      let next = start + 1; while (next < end && state.bMarks[next] < parsed.end) next++; state.line = next;
    }
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  parser.renderer.rules.fence = (tokens, index) => {
    const token = tokens[index];
    const info = token.info.trim().split(/\s+/)[0];
    const language = /^[\w+#.-]{1,40}$/.test(info) ? info : '';
    const short = token.content.length < 1200 && token.content.split('\n').length <= 13;
    return `<div class="chat-archive-code${short ? ' chat-archive-code-short' : ''}">${language ? `<div class="chat-archive-code-label">${escape(language)}</div>` : ''}<pre><code${language ? ` class="language-${escape(language)}"` : ''}>${escape(token.content)}</code></pre></div>\n`;
  };
  parser.renderer.rules.image = (tokens, index, options, env, self) => {
    if (!env.includeImages) return '';
    const token = tokens[index], src = token.attrGet('src') || '';
    const alt = self.renderInlineAsText(token.children || [], options, env);
    const source = src.startsWith('archive-asset:') ? env.assets[Number(src.slice(14))] : { url: src };
    if (!source) {
      if (!env.warn) throw new Error('An image reference could not be resolved. No file was saved.');
      env.warn('IMAGE_REFERENCE_NOT_FOUND');
      return '<span class="export-unavailable">[Image unavailable]</span>';
    }
    const placeholder = `<span class="export-image-placeholder" data-export-image="${env.images.length}">${escape(alt || 'Image')}</span>`;
    env.images.push({ source, alt, placeholder });
    return placeholder;
  };
  parser.renderer.rules.link_open = (tokens, index, options, env, self) => {
    if (env.includeLinks === false) return '';
    const href = tokens[index].attrGet('href') || '';
    if (!/^(?:https?:|mailto:|#)/i.test(href)) return '<span>';
    tokens[index].attrSet('rel', 'noopener noreferrer');
    return self.renderToken(tokens, index, options);
  };
  parser.renderer.rules.link_close = (tokens, index, options, env) => {
    if (env.includeLinks === false) return '';
    // Links cannot nest in CommonMark; find the matching opening token.
    let opening = index - 1;
    while (opening >= 0 && tokens[opening].type !== 'link_open') opening--;
    const href = tokens[opening]?.attrGet('href') || '';
    return /^(?:https?:|mailto:|#)/i.test(href) ? '</a>' : '</span>';
  };
  window.ChatArchiveMarkdown = {
    referenceImageUrl, referenceIds,
    render(source, { assets = [], includeLinks = true, includeImages = true, allowComponents = false, references = [], metadata = {}, warn = null } = {}) {
      if (/[\u0001\u0002]/.test(source)) {
        if (!warn) throw new Error('The message contains unsupported control characters. No file was saved.');
        warn('CONTROL_CHARACTER');
        source = source.replace(/[\u0001\u0002]/g, '\uFFFD');
      }
      const env = { assets, warn, images: [], slots: [], slotCharacters: 0, includeLinks, includeImages, allowComponents, references, metadata, componentCount: 0, unavailableCitations: 0 };
      const html = parser.render(source, env);
      return { html, images: env.images, componentCount: env.componentCount, unavailableCitations: env.unavailableCitations };
    }
  };
})();

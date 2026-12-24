(function () {
  if (globalThis.ChatArchiveVisual) return;

  // Inert local rendering only. No tab screenshot, page mutation, scrolling
  // or new image requests. Use the saved text on either side of each gap to
  // identify its element within an already verified assistant message.
  const ignore = [
    'script,style,link,meta,template,noscript,iframe,object,embed,video,audio,form,input,textarea,select,nav',
    '[hidden],[inert],[aria-hidden="true"],[aria-busy="true"],[role="toolbar"],[role="dialog"]',
    '[contenteditable]:not([contenteditable="false"]),.sr-only,.chat-archive-picker,.chat-archive-dock',
    '[data-user-message-bubble],[data-message-author-role="user"],[data-d-component="icon"]'
  ].join(',');
  const media = 'img,canvas,svg';
  const visual = '[data-d-component],[data-web-image-tile],[data-dil-component],[role="img"],figure,' + media;
  const compact = text => text.replace(/\s+/g, '');
  const gap = '\u0001', picture = '\u0002';

  function plan(root, item, excluded) {
    const body = item.fragment;
    if (/[\u0001\u0002]/.test(body.textContent)) return [];
    body.querySelectorAll('[data-export-icon]').forEach(el => el.remove());
    body.querySelectorAll('[data-export-image]').forEach(el => el.replaceWith(picture));
    const holes = [...body.querySelectorAll('[data-export-gap]')];
    if (!holes.length) return [];
    holes.forEach(el => el.replaceWith(gap));
    const saved = compact(body.textContent);
    const anchors = saved.split(/\u0001+/), runs = saved.match(/\u0001+/g);
    const ranges = [], visible = new Set();
    let page = '', visited = 0;
    function walk(node, depth, inside) {
      if (++visited > 10000 || depth > 64) throw Error('Snapshot too complex');
      if (node.nodeType === 3) {
        if (/[\u0001\u0002]/.test(node.data)) throw Error('Invalid snapshot text');
        page += compact(node.data);
        return;
      }
      if (node.nodeType !== 1 || excluded.has(node) || node.matches(ignore)) return;
      const style = getComputedStyle(node);
      if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || style.opacity === '0' ||
          style.contentVisibility === 'hidden' || ['fixed','sticky'].includes(style.position)) return;
      if (node.matches('button') && !inside && !node.matches(visual) && !node.querySelector(visual)) return;
      if (node !== root && node.matches('[data-chatgpt-selection-message-id],[data-message-id]') &&
          window.ChatArchiveExtractor.sourceIdOf(node) !== item.id) throw Error('Different message');
      visible.add(node);
      const start = page.length, identified = node.matches(visual);
      if (node.matches(media)) page += picture;
      else {
        for (const child of node.childNodes) walk(child, depth + 1, inside || identified);
        if (page.length === start && identified && !node.children.length &&
            (style.backgroundImage !== 'none' || style.backgroundColor !== 'rgba(0, 0, 0, 0)')) page += picture;
      }
      if (node !== root && (identified || inside) && page.length > start && !node.matches('pre,code')) {
        ranges.push({ node, start, end: page.length, identified });
      }
    }
    walk(root, 0, false);
    if (!page.startsWith(anchors[0]) || !page.endsWith(anchors.at(-1))) return [];
    const result = [];
    let pos = anchors[0].length, index = 0;
    for (const [i, run] of runs.entries()) {
      const anchor = anchors[i + 1];
      const end = i === runs.length - 1 ? page.length - anchor.length : page.indexOf(anchor, pos);
      if (end < pos || (i < runs.length - 1 && page.indexOf(anchor, end + 1) !== -1)) return [];
      // A wrapper and its sole child may share the same range. Prefer the
      // marked component including its background. Never grab a neighbour.
      const choices = ranges.filter(r => r.start >= pos && r.end <= end);
      const exact = choices.filter(r => r.start === pos && r.end === end);
      const chosen = exact.filter(r => r.identified).at(-1) || exact.at(-1);
      const imagesOnly = holes.slice(index, index + run.length).every(el => el.dataset.exportGap.startsWith('IMAGE_'));
      if (chosen && run.length === 1 && (!imagesOnly || page.slice(pos, end).includes(picture)) &&
          !(holes[index].dataset.exportGap === 'RICH_REFERENCE' && chosen.node.matches('a,[data-d-component="link"]'))) {
        result.push({ index, node: chosen.node, visible });
      } else if (run.length > 1) {
        // Adjacent gaps have no text anchor between them. Accept only a
        // complete ordered set of disjoint elements, one per gap.
        const parts = [];
        for (const r of choices) {
          if (!r.identified || (imagesOnly && !r.node.matches(media)) || (r.start === pos && r.end === end)) continue;
          // Ranges are in post-order. A parent supersedes its descendants.
          while (parts.length && r.start <= parts.at(-1).start) parts.pop();
          parts.push(r);
        }
        if (parts.length === run.length && parts.every((r, j) => r.start === (j ? parts[j-1].end : pos)) &&
            parts.at(-1).end === end) {
          parts.forEach((r, j) => result.push({ index: index + j, node: r.node, visible }));
        }
      }
      pos = end + anchor.length;
      index += run.length;
    }
    return result;
  }

  const styles = ('display position top right bottom left box-sizing width height min-width min-height max-width max-height ' +
    'margin padding border border-top border-bottom border-left border-right border-radius border-collapse border-spacing ' +
    'outline box-shadow background-color background-image background-size background-position background-repeat opacity ' +
    'font-family font-size font-weight font-style line-height letter-spacing white-space text-align text-transform ' +
    'text-decoration text-shadow color vertical-align word-break overflow-wrap direction writing-mode overflow ' +
    'flex flex-flow align-self align-items align-content justify-self justify-items justify-content gap order ' +
    'grid-template-columns grid-template-rows grid-column grid-row grid-auto-flow object-fit object-position transform ' +
    'transform-origin z-index').split(' ');
  const tags = new Set('span p strong em b i div ul ol li table thead tbody tfoot tr th td br hr sub sup'.split(' '));

  function renderSource(root, visible, width, height) {
    let characters = 0;
    function copy(node) {
      if (node.nodeType === 3) return document.createTextNode(node.data);
      if (!visible.has(node)) return null;
      const picture = node.matches(media);
      const out = document.createElement(picture ? 'img' : tags.has(node.localName) ? node.localName : 'div');
      if (picture) {
        const src = window.ChatArchiveMedia.snapshotSource(node);
        if (!src || !src.startsWith('data:image/')) throw Error('Image unavailable');
        characters += src.length;
        if (characters > 12000000) throw Error('Snapshot too large');
        out.setAttribute('src', src);
      } else {
        for (const child of node.childNodes) {
          const content = copy(child);
          if (content) out.append(content);
        }
      }
      const computed = getComputedStyle(node);
      for (const key of styles) {
        const value = computed.getPropertyValue(key);
        if (!value || /url\s*\(|image-set\s*\(|element\s*\(|paint\s*\(|[\\<>]/i.test(value)) continue;
        if (key === 'background-image' && !/^(?:none|(?:repeating-)?(?:linear|radial|conic)-gradient\()/i.test(value)) continue;
        out.style.setProperty(key, value);
      }
      if (node === root) {
        Object.assign(out.style, { position: 'relative', inset: 'auto', margin: '0', boxSizing: 'border-box',
          width: width + 'px', height: height + 'px', minWidth: '0', minHeight: '0', maxWidth: 'none', maxHeight: 'none' });
        if (computed.display === 'inline') out.style.display = 'block';
      }
      return out;
    }
    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'overflow:hidden;width:100%;height:100%';
    for (let el = root.parentElement; el; el = el.parentElement) {
      const color = getComputedStyle(el).backgroundColor;
      if (color && color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') { wrapper.style.backgroundColor = color; break; }
    }
    wrapper.append(copy(root));
    const xhtml = new XMLSerializer().serializeToString(wrapper);
    if (xhtml.length > 16000000) throw Error('Snapshot too large');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
      '"><foreignObject width="100%" height="100%">' + xhtml + '</foreignObject></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  async function raster(node, visible, check) {
    const rect = node.getBoundingClientRect();
    const width = Math.ceil(rect.width), height = Math.ceil(rect.height);
    if (!(width > 0 && height > 0) || width * height > 16000000) return null;
    const image = new Image(), canvas = document.createElement('canvas');
    let timer;
    try {
      image.src = renderSource(node, visible, width, height);
      await Promise.race([image.decode(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Snapshot timeout')), 3000);
      })]);
      check();
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0, width, height);
      // A blocked SVG can decode to an entirely transparent bitmap.
      const sample = document.createElement('canvas');
      sample.width = sample.height = 32;
      const probe = sample.getContext('2d');
      probe.drawImage(image, 0, 0, 32, 32);
      if (!probe.getImageData(0, 0, 32, 32).data.some((byte, i) => i % 4 === 3 && byte)) return null;
      const data = canvas.toDataURL('image/png');
      if (!data.startsWith('data:image/png;base64,') || data.length > 12000000) return null;
      return { data, pixels: width * height };
    } finally {
      clearTimeout(timer);
      image.removeAttribute('src');
      canvas.width = 0; canvas.height = 0;
    }
  }

  async function snapshots(root, item, check) {
    const matches = new Map(), extractor = window.ChatArchiveExtractor;
    if (item.role !== 'assistant' || !root.isConnected || extractor.sourceIdOf(root) !== item.id ||
        extractor.roleOf(root, 0) !== 'assistant') return matches;
    let targets;
    try { targets = plan(root, item, new Set(extractor.mediaExclusions(root))); }
    catch (_) { return matches; }
    if (!targets.length) return matches;
    // React can recycle a mounted node while its PNG is being decoded.
    let changed = false;
    const observer = new MutationObserver(() => { changed = true; });
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    try {
      for (const { index, node, visible } of targets) {
        check();
        if (window.ChatArchiveMedia.resourceUsage().assets >= window.ChatArchiveMedia.limits.assets) break;
        if (changed || !root.isConnected || !root.contains(node)) return new Map();
        try {
          const output = await raster(node, visible, check);
          if (changed || !root.isConnected || !root.contains(node)) return new Map();
          if (!output) continue;
          window.ChatArchiveMedia.reserveSnapshot(item.id, index, output.pixels, output.data.length);
          matches.set(index, output.data);
        } catch (_) {
          check(); // Cancellation and navigation must still abort the export.
        }
      }
      return changed || observer.takeRecords().length || extractor.sourceIdOf(root) !== item.id ? new Map() : matches;
    } finally { observer.disconnect(); }
  }

  window.ChatArchiveVisual = { snapshots };
})();

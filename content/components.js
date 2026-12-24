(function () {
  if (globalThis.ChatArchiveComponents) return;
  // A static interpreter for the layout notation stored in conversation text.
  // It never compiles/evaluates JavaScript, calls page functions or mounts UI.
  const names = new Set(['card', 'box', 'row', 'column', 'grid', 'grid-item', 'title', 'text', 'caption', 'badge', 'divider', 'spacer', 'button', 'icon', 'AsyncImage', 'Entity', 'Cite', 'svg']);
  const svgNames = 'svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask title desc marker use'.split(' ');
  const svgName = name => svgNames.find(item => item.toLowerCase() === name.toLowerCase());
  const canonicalNames = new Map([...names].map(name => [name.toLowerCase(), name]));
  const canonical = name => name.toLowerCase() === 'cite' && name !== 'Cite' ? null : canonicalNames.get(name.toLowerCase());
  // Direct HTML accepts additional passive layouts. Only the canonical name
  // reaches the renderer. Never copy a tag or its attributes into the output.
  const layoutAliases = new Map(Object.entries({
    stack: 'box', vstack: 'column', hstack: 'row', group: 'box', section: 'box', container: 'box', panel: 'box',
    label: 'text', subtitle: 'caption', heading: 'title', chip: 'badge', pill: 'badge',
    separator: 'divider', rule: 'divider', Link: 'Link', Image: 'AsyncImage', AsyncImageGroup: 'AsyncImageGroup'
  }));
  const layoutName = (name, recover) => canonical(name) || (recover && (layoutAliases.get(name) || layoutAliases.get(name.toLowerCase())));
  const inline = new Set(['text', 'badge', 'button', 'icon', 'Entity', 'Cite', 'Link']);
  const inlineTags = new Set(['strong', 'b', 'i', 'em', 'small', 'sub', 'sup', 'u', 's', 'mark', 'kbd', 'span', 'br', 'wbr']);
  const hiddenTags = new Set('script style object embed iframe frame template noscript head meta link base audio video input select textarea option canvas form image source foreignobject html body'.split(' '));
  const visibleFields = ['label', 'text', 'caption', 'title', 'alt', 'aria-label', 'subtitle', 'heading'];
  const presentation = new Set('color background width minWidth maxWidth height minHeight maxHeight size gap padding paddingX paddingY justify align columns flex weight radius border wrap direction textAlign tabularNums preserveWhitespace style variant class className'.split(' '));
  const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
  class Unsupported extends Error {
    constructor(code) { super('This content contains an unsupported layout, expression or reference. No file was saved.'); this.componentUnsupported = true; this.componentCode = code; }
  }
  const diagnosticAttributes = new Set('refs ref id value query src url alt name imageUrl imageRef searchQuery __resolutionId resolutionId category aspectRatio maxWidth gap padding paddingX paddingY width minWidth height minHeight maxHeight background color radius flex align justify weight textAlign direction columns size tabularNums preserveWhitespace border style viewBox fill stroke d points'.split(' '));
  const diagnosticCodes = new Set(['CITATION_REFS_INVALID', 'ENTITY_VALUE_INVALID', 'IMAGE_QUERY_MISSING', 'IMAGE_REFERENCE_NOT_FOUND', 'IMAGE_REFERENCE_AMBIGUOUS', 'NUMBER_FORMAT_UNSUPPORTED', 'ICON_NAME_UNSUPPORTED']);
  const valueType = value => value === null ? 'null' : Array.isArray(value) ? 'array' : ['string', 'number', 'boolean', 'object', 'undefined'].includes(typeof value) ? typeof value : 'other';
  // Diagnostics contain fixed categories and counts, never source fragments,
  // attribute values, arbitrary names, reference IDs, labels or URLs.
  function diagnose(error, component, phase, attribute, attrs) {
    if (!(error instanceof Unsupported) || error.componentDiagnostic) return;
    const report = { version: 1, reason: 'unsupported-static-component',
      component: layoutName(component || '', true) || svgName(component || '') || 'other', phase };
    if (attribute) report.attribute = diagnosticAttributes.has(attribute) ? attribute : 'other';
    if (diagnosticCodes.has(error.componentCode)) report.code = error.componentCode;
    if (error.imageReferenceDiagnostic) report.imageReferences = error.imageReferenceDiagnostic;
    if (attrs) {
      const entries = Object.entries(attrs);
      report.unknownAttributes = entries.filter(([key]) => !diagnosticAttributes.has(key)).length;
      report.attributes = entries.filter(([key]) => diagnosticAttributes.has(key)).map(([name, value]) => ({ name, type: valueType(value),
        ...(Array.isArray(value) ? { length: value.length, itemTypes: [...new Set(value.slice(0, 16).map(valueType))], truncated: value.length > 16 } : {}) }));
    }
    error.componentDiagnostic = report;
  }
  class RenderLimit extends Error {
    constructor(kind = 'card') { super(`This ${kind} exceeds the static rendering limit. No file was saved.`); }
  }
  const fail = () => { throw new Unsupported(); };
  const own = (object, key) => object != null && !forbidden.has(String(key)) && Object.hasOwn(object, key);
  function budget(state) { if (--state.steps < 0) throw new RenderLimit(); }
  const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const scalar = value => { if (value === null) return ''; if (!['string', 'number', 'boolean'].includes(typeof value) || /[\u0001\u0002]/.test(String(value))) fail(); return String(value); };

  // Balanced strings/braces also let us discard event handlers without parsing
  // or running their bodies (for example onClick={()=>GenUI.copy(item.c)}).
  function quotedEnd(source, start, depth = 0) {
    if (depth > 64) fail();
    const quote = source[start];
    for (let i = start + 1; i < source.length; i++) {
      if (source[i] === '\\') { i++; continue; }
      if (quote === '`' && source.slice(i, i + 2) === '${') { i = balancedEnd(source, i + 1, depth + 1) - 1; continue; }
      if (source[i] === quote) return i + 1;
    }
    fail();
  }
  function balancedEnd(source, start, depth = 0) {
    if (depth > 64) fail();
    const stack = [], pairs = { '{': '}', '[': ']', '(': ')' };
    for (let i = start; i < source.length; i++) {
      const char = source[i];
      if ('\'"`'.includes(char)) { i = quotedEnd(source, i, depth + 1) - 1; continue; }
      if (pairs[char]) { stack.push(pairs[char]); if (stack.length > 64) fail(); }
      else if ('}])'.includes(char)) {
        if (stack.pop() !== char) fail();
        if (!stack.length) return i + 1;
      }
    }
    fail();
  }
  function stringValue(source) {
    let result = '';
    for (let i = 1; i < source.length - 1; i++) {
      if (source[i] !== '\\') { result += source[i]; continue; }
      const char = source[++i], escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\', '"': '"', "'": "'", '`': '`', '$': '$', '/': '/' };
      if (char === 'u' && /^[0-9a-f]{4}$/i.test(source.slice(i + 1, i + 5))) { result += String.fromCharCode(parseInt(source.slice(i + 1, i + 5), 16)); i += 4; }
      else if (Object.hasOwn(escapes, char)) result += escapes[char];
      else fail();
    }
    return result;
  }
  const precedence = { '??': 1, '||': 1, '&&': 2, '===': 3, '!==': 3, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };
  function expression(source, depth = 0) {
    if (depth > 64 || source.length > 262144) fail();
    let pos = 0, nesting = 0, tokens = 0;
    const space = () => { while (/\s/.test(source[pos] || '') && pos < source.length) pos++; };
    const take = value => { space(); if (source.startsWith(value, pos)) { pos += value.length; return true; } return false; };
    const expect = value => { if (!take(value)) fail(); };
    function primary() {
      space(); if (++nesting > 64 || ++tokens > 4096) fail();
      let value, match;
      const char = source[pos];
      if (char === '"' || char === "'") { const end = quotedEnd(source, pos); value = { type: 'literal', value: stringValue(source.slice(pos, end)) }; pos = end; }
      else if (char === '`') {
        const end = quotedEnd(source, pos), pieces = []; let from = ++pos;
        while (pos < end - 1) {
          if (source[pos] === '\\') { pos += 2; continue; }
          if (source.slice(pos, pos + 2) === '${') {
            pieces.push({ type: 'literal', value: stringValue('`' + source.slice(from, pos) + '`') });
            const close = balancedEnd(source, pos + 1);
            pieces.push(expression(source.slice(pos + 2, close - 1), depth + 1)); pos = close; from = pos;
          } else pos++;
        }
        pieces.push({ type: 'literal', value: stringValue('`' + source.slice(from, end - 1) + '`') }); pos = end; value = { type: 'template', pieces };
      } else if (take('(')) { value = binary(0); expect(')'); }
      else if (take('[')) {
        const items = []; if (!take(']')) for (;;) { items.push(binary(0)); if (items.length > 512) fail(); if (take(']')) break; expect(','); if (take(']')) break; }
        value = { type: 'array', items };
      } else if (take('{')) {
        const items = []; if (!take('}')) for (;;) {
          space(); let key;
          if (source[pos] === '"' || source[pos] === "'") { const end = quotedEnd(source, pos); key = stringValue(source.slice(pos, end)); pos = end; }
          else { match = source.slice(pos).match(/^[A-Za-z_$][\w$]*/); if (!match) fail(); key = match[0]; pos += key.length; }
          if (forbidden.has(key) || items.some(item => item[0] === key)) fail();
          expect(':'); items.push([key, binary(0)]); if (items.length > 128) fail(); if (take('}')) break; expect(','); if (take('}')) break;
        }
        value = { type: 'object', items };
      } else if ((match = source.slice(pos).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/))) {
        pos += match[0].length; const number = Number(match[0]); if (!Number.isFinite(number)) fail(); value = { type: 'literal', value: number };
      } else if ((match = source.slice(pos).match(/^[A-Za-z_$][\w$]*/))) {
        pos += match[0].length; const name = match[0];
        value = ['true', 'false', 'null'].includes(name) ? { type: 'literal', value: name === 'null' ? null : name === 'true' } : { type: 'name', name };
      } else if (char === '!' || char === '-' || char === '+') { pos++; value = { type: 'unary', operator: char, value: primary() }; }
      else fail();
      for (;;) {
        if (take('.')) { space(); match = source.slice(pos).match(/^[A-Za-z_$][\w$]*/); if (!match || forbidden.has(match[0])) fail(); pos += match[0].length; value = { type: 'member', object: value, key: { type: 'literal', value: match[0] } }; }
        else if (take('[')) { const key = binary(0); expect(']'); value = { type: 'member', object: value, key }; }
        else if (take('(')) {
          // This syntax denotes our own numeric formatter, never a call to a
          // method or function supplied by the conversation.
          if (value.type !== 'member' || value.key.type !== 'literal' || value.key.value !== 'toLocaleString') fail();
          const args = [];
          if (!take(')')) for (;;) { args.push(binary(0)); if (args.length > 2) fail(); if (take(')')) break; expect(','); }
          value = { type: 'format-number', value: value.object, args };
        }
        else break;
      }
      nesting--; return value;
    }
    function binary(minimum) {
      let left = primary();
      for (;;) {
        space(); const operator = source.slice(pos).match(/^(===|!==|==|!=|<=|>=|&&|\|\||\?\?|[+\-*/%<>])/ )?.[0];
        if (!operator || precedence[operator] < minimum) break;
        pos += operator.length; left = { type: 'binary', operator, left, right: binary(precedence[operator] + 1) };
      }
      if (minimum === 0 && take('?')) { const yes = binary(0); expect(':'); left = { type: 'conditional', condition: left, yes, no: binary(0) }; }
      return left;
    }
    const result = binary(0); space(); if (pos !== source.length) fail(); return result;
  }
  const numberFormatOptions = new Set('localeMatcher numberingSystem style currency currencyDisplay currencySign unit unitDisplay notation compactDisplay useGrouping signDisplay minimumIntegerDigits minimumFractionDigits maximumFractionDigits minimumSignificantDigits maximumSignificantDigits trailingZeroDisplay'.split(' '));
  function formatNumber(value, args, state) {
    const invalid = () => { throw new Unsupported('NUMBER_FORMAT_UNSUPPORTED'); };
    if (typeof value !== 'number' || !Number.isFinite(value)) invalid();
    const [locales, supplied] = args;
    if (args.length) {
      const list = Array.isArray(locales) ? locales : [locales];
      if (!list.length || list.length > 8 || list.some(locale => typeof locale !== 'string' || locale.length > 80 || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(locale))) invalid();
    }
    const options = Object.create(null);
    if (args.length > 1) {
      if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) invalid();
      for (const [key, item] of Object.entries(supplied)) {
        if (!numberFormatOptions.has(key) || !['string', 'number', 'boolean'].includes(typeof item) ||
            typeof item === 'string' && item.length > 80 || typeof item === 'number' && (!Number.isFinite(item) || Math.abs(item) > 1000)) invalid();
        options[key] = item;
      }
    }
    const key = JSON.stringify([locales, options]);
    const formats = state.numberFormats ||= new Map();
    try {
      if (!formats.has(key)) {
        if (formats.size >= 32) invalid();
        formats.set(key, new Intl.NumberFormat(locales, options));
      }
      const result = formats.get(key).format(value);
      if (result.length > 1024) invalid();
      return result;
    } catch (_) { invalid(); }
  }
  function evaluate(ast, scope, state, depth = 0) {
    if (depth > 64) fail();
    budget(state);
    const run = node => evaluate(node, scope, state, depth + 1);
    if (ast.type === 'literal') return ast.value;
    if (ast.type === 'format-number') return formatNumber(run(ast.value), ast.args.map(run), state);
    if (ast.type === 'name') { if (!own(scope, ast.name)) fail(); return scope[ast.name]; }
    if (ast.type === 'array') return ast.items.map(run);
    if (ast.type === 'object') return Object.assign(Object.create(null), Object.fromEntries(ast.items.map(([key, value]) => [key, run(value)])));
    if (ast.type === 'template') return ast.pieces.map(piece => scalar(run(piece))).join('');
    if (ast.type === 'member') { const object = run(ast.object), key = run(ast.key); if (!['string', 'number'].includes(typeof key) || !own(object, key)) fail(); return object[key]; }
    if (ast.type === 'conditional') return run(ast.condition) ? run(ast.yes) : run(ast.no);
    if (ast.type === 'unary') { const value = run(ast.value); if (ast.operator === '!') return !value; if (typeof value !== 'number') fail(); return ast.operator === '-' ? -value : value; }
    if (ast.type === 'binary') {
      const a = run(ast.left), op = ast.operator;
      if (op === '&&') return a && run(ast.right); if (op === '||') return a || run(ast.right); if (op === '??') return a ?? run(ast.right);
      const b = run(ast.right);
      if (op === '===' || op === '==') return a === b; if (op === '!==' || op === '!=') return a !== b;
      if (op === '+' && (typeof a === 'string' || typeof b === 'string')) return scalar(a) + scalar(b);
      if (typeof a !== 'number' || typeof b !== 'number') fail();
      const result = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : op === '%' ? a % b : op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
      if (typeof result === 'number' && !Number.isFinite(result)) fail(); return result;
    }
    fail();
  }

  function starts(source, pos = 0, recover = false) { const match = source.slice(pos).match(/^<([A-Za-z][\w-]*)(?=[\s/>])/); return !!match && !!layoutName(match[1], recover); }
  // Locate a failed component without interpreting its attributes or program.
  // Restrict lookahead so broken markup cannot consume the rest of the chat.
  function skipComponent(source, start) {
    const tag = source.slice(start, start + 128).match(/^<([A-Za-z][\w-]*(?:[.:][A-Za-z][\w-]*)*)(?=[\s/>])/);
    if (!tag) return -1;
    const name = tag[1], close = `</${name}>`, limit = Math.min(source.length, start + 200000);
    let depth = 0;
    for (let i = start; i < limit;) {
      if (source.startsWith(close, i)) {
        i += close.length;
        depth--;
        if (depth === 0) return i;
      } else if (source.startsWith('<' + name, i) && /[\s/>]/.test(source[i + name.length + 1])) {
        depth++;
        i += name.length + 1;
        while (i < limit && source[i] !== '>') {
          if (/['"`]/.test(source[i])) i = quotedEnd(source, i);
          else if (source[i] === '{') i = balancedEnd(source, i);
          else i++;
        }
        if (i >= limit) break;
        if (source[i - 1] === '/') depth--;
        if (depth === 0) return i + 1;
        i++;
      } else i++;
    }
    return -1;
  }
  function read(source, start = 0, recover = false) {
    let pos = start, count = 0, location = { component: 'other', attribute: null };
    function sequence(closing, depth, inSvg = false, allowElse = false) {
      if (depth > 48) fail(); const nodes = [], bindings = new Set(); let text = '';
      const flush = () => { if (text) { nodes.push({ type: 'text', value: text }); text = ''; } };
      while (pos < source.length) {
        if (++count > 200000) fail();
        if (allowElse && source.startsWith('{:else}', pos)) {
          flush(); pos += 7;
          return { children: nodes, alternate: sequence(closing, depth + 1) };
        }
        if (closing && source.startsWith(closing, pos)) { flush(); pos += closing.length; return nodes; }
        // Literal Markdown code, including component examples, stays inert.
        if (source[pos] === '`' || source.startsWith('~~~', pos)) {
          const mark = source.slice(pos).match(/^(`+|~{3,})/)[0], end = source.indexOf(mark, pos + mark.length);
          if (end >= 0) { text += source.slice(pos, end + mark.length); pos = end + mark.length; continue; }
        }
        if (source[pos] === '\\' && pos + 1 < source.length) { text += source.slice(pos, pos + 2); pos += 2; continue; }
        if (source.startsWith('{@body', pos) || (recover && !inSvg && source.startsWith('{@const ', pos))) {
          // Only a local immutable data binding, not a JavaScript body. The
          // existing expression parser excludes calls, assignments and globals.
          flush(); const end = balancedEnd(source, pos);
          const body = source.startsWith('{@body', pos) ? source.slice(pos + 6, end - 1) : ' ' + source.slice(pos + 2, end - 1);
          const declaration = body.match(/^\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+?)\s*;?\s*$/);
          if (inSvg || !declaration || forbidden.has(declaration[1]) || bindings.has(declaration[1]) || bindings.size >= 128) fail();
          bindings.add(declaration[1]);
          nodes.push({ type: 'constant', name: declaration[1], value: expression(declaration[2]) });
          pos = end; continue;
        }
        if (source.startsWith('{#each ', pos)) {
          flush(); const end = balancedEnd(source, pos), header = source.slice(pos + 7, end - 1).match(/^([\s\S]+)\s+as\s+([A-Za-z_$][\w$]*)(?:\s*,\s*([A-Za-z_$][\w$]*))?\s*$/);
          if (!header || forbidden.has(header[2]) || forbidden.has(header[3])) fail(); pos = end;
          nodes.push({ type: 'each', value: expression(header[1]), name: header[2], index: header[3], children: sequence('{/each}', depth + 1, inSvg) }); continue;
        }
        if (source.startsWith('{#if ', pos)) {
          flush(); const end = balancedEnd(source, pos), value = expression(source.slice(pos + 5, end - 1)); pos = end;
          const branch = sequence('{/if}', depth + 1, inSvg, recover && !inSvg);
          nodes.push({ type: 'if', value, children: branch.children || branch, alternate: branch.alternate || [] }); continue;
        }
        if (source[pos] === '{') {
          flush();
          const end = balancedEnd(source, pos);
          try { nodes.push({ type: 'expression', value: expression(source.slice(pos + 1, end - 1)) }); }
          catch (error) {
            if (!recover || inSvg || !(error instanceof Unsupported) || /[#:@/]/.test(source[pos + 1])) throw error;
            diagnose(error, location.component, 'expression');
            nodes.push({ type: 'unsupported', diagnostic: error.componentDiagnostic });
          }
          pos = end; continue;
        }
        if (source[pos] === '<' && /^<\/?[A-Za-z]/.test(source.slice(pos))) {
          flush();
          const childStart = pos, parent = location;
          try {
            nodes.push(component(depth + 1, inSvg));
          } catch (error) {
            if (!recover || inSvg || !(error instanceof Unsupported)) throw error;
            const end = skipComponent(source, childStart);
            if (end < 0) throw error;
            diagnose(error, location.component, 'parse', location.attribute);
            location = parent; pos = end;
            nodes.push({ type: 'unsupported', diagnostic: error.componentDiagnostic });
          }
          continue;
        }
        text += source[pos++];
      }
      if (closing) fail(); flush(); return nodes;
    }
    function component(depth, inSvg = false) {
      if (depth > 48) fail(); let match = source.slice(pos).match(/^<([A-Za-z][\w-]*)/);
      // Namespaced and qualified children are passive containers. Their
      // names never become HTML tags, object lookups or function calls.
      if (recover && depth > 0 && !inSvg && match && /[.:]/.test(source[pos + match[0].length] || '')) {
        match = source.slice(pos).match(/^<([A-Za-z][\w-]*(?:[.:][A-Za-z][\w-]*)+)(?=[\s/>])/);
      }
      let name = match && (inSvg ? svgName(match[1]) : layoutName(match[1], recover));
      // Inside a known card, unrecognized presentation wrappers can carry
      // real text. Only parse their children and visible labels. Never emit
      // the original element, arbitrary attributes, scripts or hidden values.
      if (!name && match && recover && depth > 0 && !inSvg) {
        const tag = match[1].toLowerCase();
        if (inlineTags.has(tag)) name = tag;
        else if (tag === 'image' || tag === 'img') name = 'AsyncImage';
        else if (tag === 'link' || tag === 'a') name = 'Link';
        else if (tag === 'hr') name = 'divider';
        else if (!tag.split(/[.:]/).some(part => hiddenTags.has(part))) name = 'wrapper';
      }
      const parent = location; location = { component: name || 'other', attribute: null };
      if (!name) fail();
      const done = node => { location = parent; return node; };
      const sourceName = match[1], attrs = Object.create(null); pos += match[0].length;
      for (;;) {
        while (/\s/.test(source[pos] || '') && pos < source.length) pos++;
        if (source.startsWith('/>', pos)) { pos += 2; return done({ type: 'component', name, attrs, children: [] }); }
        if (source[pos] === '>') {
          pos++;
          if (name === 'br' || name === 'wbr' || (name === 'AsyncImage' && sourceName.toLowerCase() === 'img') ||
              (name === 'divider' && sourceName.toLowerCase() === 'hr')) {
            if (source.startsWith(`</${sourceName}>`, pos)) pos += sourceName.length + 3;
            return done({ type: 'component', name, attrs, children: [] });
          }
          break;
        }
        const passive = name === 'wrapper' || inlineTags.has(name);
        // Ignore spread props and directives on presentation wrappers. Only
        // visible fields and children enter the static interpreter.
        if (passive && source[pos] === '{') { pos = balancedEnd(source, pos); continue; }
        const attr = source.slice(pos).match(passive ? /^([A-Za-z_:@][\w.:@-]*)/ : /^([A-Za-z_][\w-]*)/);
        if (!attr) fail();
        pos += attr[0].length;
        location.attribute = attr[1];
        const discard = /^on/i.test(attr[1]) || (passive && !visibleFields.includes(attr[1]));
        while (/\s/.test(source[pos] || '') && pos < source.length) pos++;
        let value = { type: 'literal', value: true };
        if (source[pos] === '=') {
          pos++; while (/\s/.test(source[pos] || '') && pos < source.length) pos++;
          if (source[pos] === '{') {
            const end = balancedEnd(source, pos);
            if (!discard) {
              try { value = expression(source.slice(pos + 1, end - 1)); }
              catch (error) {
                if (!recover || inSvg || name === 'svg' || (!passive && !presentation.has(attr[1])) || !(error instanceof Unsupported)) throw error;
                pos = end;
                continue;
              }
            }
            pos = end;
          }
          else if (source[pos] === '"' || source[pos] === "'") { const end = quotedEnd(source, pos); value = { type: 'literal', value: stringValue(source.slice(pos, end)) }; pos = end; }
          else if (discard && passive) {
            const token = source.slice(pos).match(/^[^\s"'{}<>`]+?(?=\s|\/?>)/);
            if (!token) fail();
            pos += token[0].length;
          }
          else if (recover && !inSvg && name !== 'svg') {
            // Bare tokens such as align=start or flex=1 are data, never code.
            const token = source.slice(pos, pos + 130).match(/^(?:[A-Za-z_][\w-]*|#[\da-fA-F]{3,8}|\d+(?:\.\d+)?(?:px|rem|em|%|xl|xs)?)(?=\s|\/?>)/);
            if (!token) fail();
            const literal = token[0];
            value = { type: 'literal', value: /^\d+(?:\.\d+)?$/.test(literal) ? Number(literal)
              : literal === 'true' || literal === 'false' ? literal === 'true' : literal };
            pos += literal.length;
          } else fail();
        }
        if (forbidden.has(attr[1]) || Object.hasOwn(attrs, attr[1])) fail();
        if (!discard) attrs[attr[1]] = value;
      }
      location.attribute = null;
      return done({ type: 'component', name, attrs, children: sequence(`</${sourceName}>`, depth + 1, inSvg || name === 'svg') });
    }
    try { const node = component(0); return { node, end: pos }; }
    catch (error) {
      if (recover && error instanceof Unsupported) {
        let end;
        try { end = skipComponent(source, start); }
        catch (reason) { if (!(reason instanceof Unsupported)) throw reason; }
        if (!(end > start)) {
          const lineEnd = source.indexOf('\n', start);
          end = lineEnd < 0 ? source.length : lineEnd;
        }
        diagnose(error, location.component, 'parse', location.attribute);
        return { node: { type: 'unsupported', diagnostic: error.componentDiagnostic }, end };
      }
      diagnose(error, location.component, 'parse', location.attribute); throw error;
    }
  }

  // Serialize only passive SVG shapes. Expressions use the same bounded data
  // interpreter as cards; no SVG source, script or event handler is executed.
  const svgAttributes = 'id viewBox width height x y dx dy x1 x2 y1 y2 cx cy r rx ry d points transform preserveAspectRatio fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color font-family font-size font-weight font-style text-anchor dominant-baseline clip-path clip-rule mask marker-start marker-mid marker-end markerWidth markerHeight refX refY orient markerUnits gradientUnits gradientTransform offset stop-color stop-opacity href xmlns'.split(' ');
  const svgStyleProperties = new Set('fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color font-family font-size font-weight font-style text-anchor dominant-baseline'.split(' '));
  function svgAttribute(name) {
    const dashed = name.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
    return svgAttributes.find(item => item.toLowerCase() === name.toLowerCase() || item === dashed);
  }
  function svgEntities(value) {
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
    return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#x[0-9a-f]{1,6}|#\d{1,7});/gi, (token, name) => {
      if (Object.hasOwn(entities, name)) return entities[name];
      const number = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : name.startsWith('#') ? Number(name.slice(1)) : NaN;
      return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : token;
    });
  }
  function svgValue(name, value) {
    let text = svgEntities(scalar(value));
    if (/[<>\\\u0000-\u001f]/.test(text) || /(?:javascript:|data:|expression\s*\(|@import)/i.test(text)) fail();
    if (name === 'xmlns') { if (text !== 'http://www.w3.org/2000/svg') fail(); return text; }
    if (name === 'href' && !/^#[\w.-]+$/.test(text)) fail();
    if (/url\s*\(/i.test(text)) {
      const local = text.match(/^url\(\s*['"]?(#[\w.-]+)['"]?\s*\)$/i); if (!local) fail();
      text = `url(${local[1]})`;
    }
    if (/^(?:https?:|file:|\/\/)/i.test(text)) fail();
    return text.replace(/\bcurrentColor\b/gi, '#1d2026');
  }
  function svgSource(root, scope, state) {
    let characters = 0;
    const write = value => {
      characters += value.length;
      if (characters > 1024 * 1024) throw new RenderLimit('diagram');
      return value;
    };
    const children = (nodes, local) => nodes.map(node => visit(node, local)).join('');
    function visit(node, local) {
      budget(state); if (++state.nodes > 10000) throw new RenderLimit('diagram');
      if (node.type === 'text') return write(escape(svgEntities(node.value)));
      if (node.type === 'expression') return write(escape(scalar(evaluate(node.value, local, state))));
      if (node.type === 'if') return evaluate(node.value, local, state) ? children(node.children, local) : '';
      if (node.type === 'each') {
        const values = evaluate(node.value, local, state); if (!Array.isArray(values) || values.length > 512) fail();
        return values.map((value, index) => children(node.children, Object.assign(Object.create(null), local, { [node.name]: value }, node.index ? { [node.index]: index } : {}))).join('');
      }
      if (!svgNames.includes(node.name)) fail();
      const attrs = Object.create(null), overrides = Object.create(null);
      for (const [key, ast] of Object.entries(node.attrs)) {
        const value = evaluate(ast, local, state);
        if (key === 'style') {
          const styles = typeof value === 'string' ? value.split(';').filter(part => part.trim()).map(part => {
            const colon = part.indexOf(':'); if (colon < 0) fail(); return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()];
          }) : value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : null;
          if (!styles) fail();
          for (const [property, item] of styles) {
            const attribute = svgAttribute(property); if (!svgStyleProperties.has(attribute)) fail();
            overrides[attribute] = svgValue(attribute, item);
          }
          continue;
        }
        const attribute = svgAttribute(key); if (!attribute) fail();
        attrs[attribute] = svgValue(attribute, value);
      }
      Object.assign(attrs, overrides);
      if (node === root) {
        const box = (attrs.viewBox || '').trim().split(/[\s,]+/).map(Number);
        const hasBox = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
        for (const [name, index] of [['width', 2], ['height', 3]]) {
          const value = attrs[name], dimension = /^(?:\d+(?:\.\d*)?|\.\d+)(?:px)?$/.test(value || '') ? parseFloat(value) : hasBox ? box[index] : 0;
          if (!(dimension > 0 && Number.isFinite(dimension))) fail();
          attrs[name] = String(dimension);
        }
        attrs.xmlns = 'http://www.w3.org/2000/svg';
        attrs.fill ||= '#1d2026'; attrs['font-family'] ||= 'sans-serif';
      }
      const attributes = Object.entries(attrs).map(([name, value]) => ` ${name}="${escape(value)}"`).join('');
      return write(`<${node.name}${attributes}>`) + children(node.children, local) + write(`</${node.name}>`);
    }
    return visit(root, scope);
  }

  const palette = { 'surface': '#ffffff', 'surface-elevated': '#ffffff', 'surface-secondary': '#f3f4f6', 'surface-tertiary': '#e5e7eb', 'primary': '#1d2026', 'secondary': '#596273', 'tertiary': '#6b7280', 'subtle': '#d1d5db', 'success': '#166534', 'warning': '#92400e', 'danger': '#b91c1c', 'info': '#1d4ed8', 'transparent': 'transparent' };
  // Local artwork only. No icon lookup may issue a network request.
  const icons = {
    'check': '<path d="m5 12 4 4L19 6"/>',
    'x': '<path d="m6 6 12 12M6 18 18 6"/>',
    'x-circle': '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m-6 0 6-6"/>',
    'alert-circle': '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v.1"/>',
    'info': '<circle cx="12" cy="12" r="9"/><path d="M12 16v-5h-1m1-3v.1"/>',
    'pause-circle': '<circle cx="12" cy="12" r="9"/><path d="M10 9v6m4-6v6"/>',
    'play-circle': '<circle cx="12" cy="12" r="9"/><path d="M10 8v8l6-4z"/>',
    'star': '<path d="m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"/>',
    'heart': '<path d="M12 21 4 13C-3 6 6 0 12 7c6-7 15-1 8 6Z"/>',
    'lightbulb': '<path d="M9 17c0-3-4-4-4-8a7 7 0 1 1 14 0c0 4-4 5-4 8zM10 21h4"/>',
    'watch': '<circle cx="12" cy="12" r="7"/><path d="m8 6 1-4h6l1 4M8 18l1 4h6l1-4M12 8v4l2 2"/>',
    'clock': '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
    'shield-check': '<path d="m12 2 8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6"/>',
    'external-link': '<path d="M10 5H4v15h15v-6M13 4h7v7m0-7L10 14"/>',
    'link': '<path d="m9 15 6-6m-5 0 4-4a4 4 0 1 1 6 6l-4 4m-2 0-4 4a4 4 0 1 1-6-6l4-4"/>',
    'search': '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
    'file-text': '<path d="M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h6"/>',
    'download': '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
    'calendar': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4"/>',
    'map-pin': '<path d="M12 22Q4 14 4 10a8 8 0 1 1 16 0q0 4-8 12Z"/><circle cx="12" cy="10" r="3"/>',
    'user': '<circle cx="12" cy="8" r="4"/><path d="M4 21q0-6 8-6t8 6"/>',
    'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    'alert-triangle': '<path d="M10.3 3.8a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4m0 3v.1"/>',
    'copy': '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>'
  };
  const iconAliases = new Map(Object.entries({
    'circle-check': 'check-circle', 'circle-check-big': 'check-circle', 'check-circle-2': 'check-circle',
    'circle-alert': 'alert-circle', 'triangle-alert': 'alert-triangle', 'circle-x': 'x-circle',
    'circle-pause': 'pause-circle', 'circle-play': 'play-circle', 'info-circle': 'info',
    'checkmark': 'check', 'close': 'x', 'light-bulb': 'lightbulb'
  }));
  const symbols = new Map(Object.entries({
    'arrow-right': '→', 'arrow-left': '←', 'arrow-up': '↑', 'arrow-down': '↓',
    'arrow-up-right': '↗', 'arrow-down-right': '↘', 'chevron-right': '›', 'chevron-left': '‹',
    'chevron-up': '⌃', 'chevron-down': '⌄', 'trending-up': '↗', 'trending-down': '↘',
    'plus': '+', 'minus': '−', 'equal': '=', 'percent': '%', 'dollar-sign': '$', 'euro': '€',
    'square': '□', 'circle': '○', 'dot': '•', 'triangle': '△', 'diamond': '◇', 'hash': '#',
    'sun': '☀', 'cloud': '☁', 'moon': '☾', 'snowflake': '❄', 'sparkles': '✧', 'sparkle': '✦',
    'zap': '⚡', 'settings': '⚙', 'mail': '✉', 'phone': '☎', 'music': '♫', 'play': '▶', 'pause': 'Ⅱ',
    'refresh-cw': '↻', 'refresh-ccw': '↺', 'repeat': '⇄', 'infinity': '∞', 'scale': '⚖'
  }));
  function renderIcon(attrs, recover) {
    const raw = attrs.name;
    if (typeof raw !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/i.test(raw)) throw new Unsupported('ICON_NAME_UNSUPPORTED');
    const key = recover ? raw.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replaceAll('_', '-').replace(/^lucide-/, '') : raw;
    const name = iconAliases.get(key) || key;
    const style = escape(styles('icon', attrs, recover));
    const base = 'data-d-component="icon" data-export-icon=""';
    if (own(icons, name)) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${paint(attrs.color, 'primary', recover)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
      return `<img ${base} alt="${escape(raw)}" src="data:image/svg+xml;charset=utf-8,${escape(encodeURIComponent(svg))}" style="${style};display:inline-block;width:1em;height:1em;flex-shrink:0;vertical-align:middle;margin:0">`;
    }
    if (!recover) throw new Unsupported('ICON_NAME_UNSUPPORTED');
    // Keep a readable equivalent of a new icon instead of assigning it an
    // unrelated glyph. Labels go only to the exported file, never diagnostics.
    const label = escape([attrs.alt, attrs['aria-label'], attrs.title].find(v => typeof v === 'string' && v.trim()) || key.replaceAll('-', ' '));
    const symbol = symbols.get(name);
    return `<span ${base} role="img" aria-label="${label}" style="${style};vertical-align:middle;${symbol ? 'line-height:1' : 'font-size:.85em;overflow-wrap:anywhere'}">${symbol || '[' + label + ']'}</span>`;
  }
  function paint(value, fallback, recover) {
    try { return color(value || fallback); }
    catch (error) { if (!recover || !(error instanceof Unsupported)) throw error; return palette[fallback]; }
  }
  function color(value) { if (typeof value !== 'string') fail(); const text = value; if (Object.hasOwn(palette, text)) return palette[text]; if (/^#[0-9a-f]{3,8}$/i.test(text) && [4,5,7,9].includes(text.length)) return text; if (/^(?:black|white|red|green|blue|gray|grey|orange|purple)$/i.test(text)) return text; fail(); }
  function length(value) { if (typeof value === 'number' && value >= 0 && value <= 4096) return `${value}px`; if (typeof value === 'string' && /^(?:\d+(?:\.\d+)?)(?:px|%|rem|em)$/.test(value) && parseFloat(value) <= 4096) return value; fail(); }
  function styles(name, attrs, recover = false) {
    const values = ['min-width:0', 'max-width:100%', 'box-sizing:border-box'];
    const set = (property, value) => values.push(`${property}:${value}`);
    if (['card', 'box', 'row', 'column'].includes(name)) { set('display', 'flex'); set('flex-direction', name === 'row' ? 'row' : 'column'); set('gap', name === 'row' ? '8px' : '0'); }
    if (name === 'card') { set('padding', '16px'); set('border', '1px solid #d1d5db'); set('border-radius', '12px'); set('background-color', '#ffffff'); set('margin', '12px 0'); }
    if (name === 'grid') {
      let columns = attrs.columns ?? 2;
      if (recover && typeof columns === 'string' && /^\d+$/.test(columns)) columns = Number(columns);
      if (!Number.isInteger(columns) || columns < 1 || columns > 12) {
        if (!recover) fail();
        columns = 1;
      }
      set('display', 'grid');
      set('grid-template-columns', `repeat(${columns},minmax(0,1fr))`);
      set('gap', '12px');
    }
    if (name === 'spacer') set('flex', '1 1 0%');
    if (name === 'caption') { set('font-size', '13px'); set('color', '#596273'); }
    if (name === 'title') { set('display', 'block'); set('font-size', '24px'); set('font-weight', '600'); set('line-height', '1.25'); }
    if (name === 'badge') { set('display', 'inline-block'); set('padding', '2px 7px'); set('border', '1px solid currentColor'); set('border-radius', '5px'); set('font-size', '12px'); }
    if (name === 'divider') { set('border', '0'); set('border-top', `1px solid ${paint(attrs.color, 'subtle', recover)}`); set('width', '100%'); set('margin', '8px 0'); }
    function apply(key, value) {
      if (recover && typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) &&
          ['gap', 'padding', 'paddingX', 'paddingY', 'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'size', 'radius'].includes(key)) value = Number(value);
      if (['gap', 'padding', 'paddingX', 'paddingY'].includes(key)) {
        if (typeof value !== 'number' || value < 0 || value > 64) fail();
        set(({ paddingX: 'padding-inline', paddingY: 'padding-block' })[key] || key, `${value * 4}px`);
      } else if (['width', 'minWidth', 'maxWidth', 'height', 'minHeight', 'maxHeight'].includes(key)) set(key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()), length(value));
      else if (key === 'background' || key === 'color') set(key === 'background' ? 'background-color' : 'color', color(value));
      else if (key === 'radius') { const radius = { none: '0', sm: '4px', md: '8px', lg: '12px', xl: '16px', full: '999px' }; set('border-radius', Object.hasOwn(radius, value) ? radius[value] : length(value)); }
      else if (key === 'flex') { const number = Number(value); if (!Number.isFinite(number) || number < 0 || number > 100) fail(); set('flex', `${number} 1 0%`); }
      else if (key === 'align' || key === 'justify') { const choices = { start: 'flex-start', end: 'flex-end', center: 'center', stretch: 'stretch', between: 'space-between', around: 'space-around' }; if (!own(choices, value)) fail(); set(key === 'align' ? 'align-items' : 'justify-content', choices[value]); }
      else if (recover && key === 'wrap' && [true, 'wrap', 'nowrap', 'wrap-reverse'].includes(value)) set('flex-wrap', value === true ? 'wrap' : value);
      else if (recover && key === 'weight' && /^[1-9]00$/.test(value)) set('font-weight', value);
      else if (key === 'weight') { const choices = { normal: 400, medium: 500, semibold: 600, bold: 700 }; if (!own(choices, value)) fail(); set('font-weight', choices[value]); }
      else if (key === 'textAlign') { if (!['start', 'end', 'left', 'right', 'center'].includes(value)) fail(); set('text-align', value); }
      else if (key === 'direction') { if (!['row', 'col', 'column'].includes(value)) fail(); set('flex-direction', value === 'row' ? 'row' : 'column'); }
      else if (key === 'size') {
        const sizes = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36 };
        if (recover && value === 'md') value = 'base';
        if (own(sizes, value)) set('font-size', `${sizes[value]}px`);
        else if (recover && (typeof value === 'number' || /^\d+px$/.test(value)) && parseFloat(value) > 0 && parseFloat(value) <= 128) set('font-size', length(value));
        else fail();
      }
      else if (key === 'tabularNums') { if (typeof value !== 'boolean') fail(); if (value) set('font-variant-numeric', 'tabular-nums'); }
      else if (key === 'preserveWhitespace') { if (typeof value !== 'boolean') fail(); if (value) set('white-space', 'pre-wrap'); }
      else if (key === 'border') { if (typeof value !== 'boolean') fail(); if (value) set('border', '1px solid #d1d5db'); }
    }
    for (const [key, value] of Object.entries(attrs)) {
      if (recover && !['number', 'string', 'boolean'].includes(typeof value)) continue;
      // Styling is optional in HTML. Keep sibling styles and the body that
      // has already been rendered. Budgets and content errors still propagate.
      try { apply(key, value); }
      catch (error) { if (!recover || !(error instanceof Unsupported)) throw error; }
    }
    return values.join(';');
  }
  function render(node, context, scope = Object.create(null), state = { steps: 50000, nodes: 0 }) {
    let phase = 'expression', attribute = null;
    const attrs = Object.create(null);
    try {
      budget(state); if (++state.nodes > 10000) throw new RenderLimit();
      if (node.type === 'unsupported') {
        const error = new Unsupported();
        error.componentDiagnostic = node.diagnostic;
        throw error;
      }
      const evaluateHere = value => evaluate(value, scope, state);
      if (node.type === 'constant') {
        // sequence() supplies a fresh local scope. A child binding can shadow
        // a parent but cannot read its own uninitialized value or leak out.
        delete scope[node.name];
        scope[node.name] = evaluateHere(node.value);
        return { html: '', inline: true };
      }
      if (node.type === 'expression') return { html: escape(scalar(evaluateHere(node.value))), inline: true };
      if (node.type === 'each') {
        const values = evaluateHere(node.value); if (!Array.isArray(values) || values.length > 512) fail();
        return { html: values.map((value, index) => context.sequence(node.children, Object.assign(Object.create(null), scope, { [node.name]: value }, node.index ? { [node.index]: index } : {}), state)).join(''), inline: false };
      }
      if (node.type === 'if') return { html: context.sequence(evaluateHere(node.value) ? node.children : node.alternate, scope, state), inline: false };
      phase = 'svg';
      if (node.name === 'svg') return { html: context.includeImages === false ? '' : context.svg(svgSource(node, scope, state)), inline: false };
      phase = 'attribute';
      for (const [name, value] of Object.entries(node.attrs)) {
        attribute = name;
        try { attrs[name] = evaluateHere(value); }
        catch (error) {
          if (!context.recover || (node.name !== 'wrapper' && !presentation.has(name)) || !(error instanceof Unsupported)) throw error;
        }
      }
      attribute = null;
      const name = node.name;
      if (name === 'icon') {
        phase = 'reference';
        return { html: renderIcon(attrs, context.recover), inline: true };
      }
      phase = 'reference';
      if (['Cite', 'Entity', 'AsyncImage', 'AsyncImageGroup'].includes(name)) return { html: context.reference(name, attrs), inline: inline.has(name) };
      phase = 'children';
      if (name === 'br' || name === 'wbr') return { html: `<${name}>`, inline: true };
      const child = context.sequence(node.children, scope, state, inline.has(name) || inlineTags.has(name));
      if (inlineTags.has(name)) return { html: `<${name}>${child}</${name}>`, inline: true };
      if (name === 'wrapper') {
        if (child.trim()) return { html: child, inline: false };
        for (const key of visibleFields) {
          if (typeof attrs[key] === 'string' && attrs[key].trim()) return { html: escape(attrs[key]), inline: true };
        }
        fail();
      }
      if (name === 'Link') {
        const href = attrs.url || attrs.href;
        if (!child && typeof attrs.label !== 'string' && typeof href !== 'string') fail();
        const label = child || escape(typeof attrs.label === 'string' ? attrs.label : 'Link');
        return { html: context.link(href, label), inline: true };
      }
      const tag = name === 'divider' ? 'hr' : inline.has(name) ? 'span' : 'div';
      phase = 'style';
      const html = `<${tag} class="chat-archive-component export-static-component" data-d-component="${name}" style="${escape(styles(name, attrs, context.recover))}">${tag === 'hr' ? '' : `${child}</${tag}>`}`;
      return { html, inline: inline.has(name) };
    } catch (error) { diagnose(error, node.name, phase, attribute, attrs); throw error; }
  }
  // Read only compiler-emitted AsyncImage property records. The surrounding
  // program is never run, and neither expressions nor functions resolve an ID.
  function imageBindings(bundle, groups = false) {
    const code = bundle?.code, constants = bundle?.constants;
    if (typeof code !== 'string' || code.length > 2 * 1024 * 1024) return [];
    const bindings = [];
    const savedString = ast => {
      if (ast?.type === 'literal' && typeof ast.value === 'string') return ast.value;
      if (ast?.type === 'member' && ast.object.type === 'name' && ast.object.name === '__dilConstants' &&
          ast.key.type === 'literal' && typeof ast.key.value === 'string' && own(constants, ast.key.value) &&
          typeof constants[ast.key.value] === 'string') return constants[ast.key.value];
      fail();
    };
    function savedRefs(ast) {
      if (ast?.type === 'array') return ast.items.map(savedString);
      if (ast?.type === 'member' && ast.object.type === 'name' && ast.object.name === '__dilConstants' &&
          ast.key.type === 'literal' && own(constants, ast.key.value)) {
        const refs = constants[ast.key.value];
        if (Array.isArray(refs) && refs.every(item => typeof item === 'string')) return refs;
      }
      return [savedString(ast)];
    }
    const pattern = groups ? /^__dil\s*\.\s*jsxs?\s*\(\s*AsyncImageGroup\s*,\s*(?=\{)/
      : /^__dil\s*\.\s*jsxs?\s*\(\s*AsyncImage\s*,\s*(?=\{)/;
    try {
      for (let pos = 0; pos < code.length;) {
        if ('\'"`'.includes(code[pos])) { pos = quotedEnd(code, pos); continue; }
        if (code.startsWith('//', pos)) { const end = code.indexOf('\n', pos + 2); pos = end < 0 ? code.length : end + 1; continue; }
        if (code.startsWith('/*', pos)) { const end = code.indexOf('*/', pos + 2); if (end < 0) fail(); pos = end + 2; continue; }
        // Do not mistake a regex literal for executable component syntax. This
        // deliberately declines programs needing a full JavaScript tokenizer.
        if (code[pos] === '/') return [];
        const call = code[pos] === '_' && !/[\w$.]/.test(code[pos - 1] || '') &&
          code.slice(pos).match(pattern);
        if (!call) { pos++; continue; }
        const start = pos + call[0].length, end = balancedEnd(code, start);
        if (!/^\s*[,)]/.test(code.slice(end))) fail();
        try {
          const props = expression(code.slice(start, end));
          if (props.type !== 'object') fail();
          const attrs = new Map(props.items);
          const resolution = attrs.get('__resolutionId') ?? attrs.get('resolutionId');
          if (groups) {
            if (attrs.has('refs') && resolution) {
              const ids = savedRefs(resolution), refs = savedRefs(attrs.get('refs'));
              if (ids.length) bindings.push({ refs, id: ids.length === 1 ? ids[0] : JSON.stringify(ids) });
            }
          } else bindings.push({ query: savedString(attrs.get('query')), id: savedString(resolution) });
        } catch (error) {
          // The complete boundary of this call is known. A dynamic, unreadable
          // group must not discard static bindings from the other cards.
          if (!groups || !(error instanceof Unsupported)) throw error;
        }
        if (bindings.length > 4096) fail();
        pos = end;
      }
      return bindings;
    } catch (_) { return []; }
  }
  window.ChatArchiveComponents = { starts, read, render, Unsupported, RenderLimit, escape, inline, imageBindings };
})();

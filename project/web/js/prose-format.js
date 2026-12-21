// Lightweight inline formatting for play-area prose.
//
// Handles the markdown-ish markers models actually emit in roleplay:
// *italic*, **bold**, ***bold italic***, _italic_, __bold__, ~~strike~~,
// and `inline code`. Delimiters follow CommonMark-style flanking rules so
// `2 * 3 * 4`, snake_case names, and bullet leading `*` stay literal.
// Unmatched markers are left as plain text.
//
// Text is rendered through DOM nodes (never innerHTML), and slop-profile
// highlights are applied by source character range so repaired/pending
// spans still line up with the formatted output. Blank lines split the
// text into blocks so emphasis cannot span a paragraph break. During
// streaming, DOM nodes before the last unstable marker are kept and only
// the short tail is re-rendered.

const STYLE_TAGS = {
  strong: 'strong',
  em: 'em',
  strike: 'del',
};

const SPECIAL_CHARS = /[*_~`\\]/;

const isWhitespace = (ch) => !ch || /\s/.test(ch);
const isPunctuation = (ch) => !!ch && /[\p{P}\p{S}]/u.test(ch);
const isEscapable = (ch) => !!ch && /[\p{P}\p{S}]/u.test(ch);

// Split source into delimiter/code/text tokens for one paragraph block.
// Every token keeps its source start/end so highlights can be mapped back
// after delimiters have been removed from the visible text.
//
// `unstable` collects source offsets that are not final yet: a delimiter,
// backslash escape, or backtick run sitting at the very end of a block that
// is still being streamed can still change when more text arrives. Only
// blocks flagged `isFinalBlock` can grow, so only they report instability.
function tokenizeBlock(str, baseOffset, prevChar, isFinalBlock) {
  const tokens = [];
  const unstable = [];
  const len = str.length;
  let i = 0;
  let textStart = 0;

  const flushText = (end) => {
    if (end > textStart) {
      tokens.push({
        type: 'text',
        text: str.slice(textStart, end),
        start: baseOffset + textStart,
        end: baseOffset + end,
      });
    }
  };

  while (i < len) {
    const ch = str[i];

    // Backslash escape: \* renders a literal asterisk. The backslash
    // itself is dropped; the token points at the escaped character.
    if (ch === '\\' && i + 1 < len && isEscapable(str[i + 1])) {
      flushText(i);
      tokens.push({
        type: 'text',
        text: str[i + 1],
        start: baseOffset + i + 1,
        end: baseOffset + i + 2,
      });
      i += 2;
      textStart = i;
      continue;
    }

    // Any other backslash (trailing, or before a non-escapable char) stays
    // literal. Flush first so a trailing backslash starts its own node.
    if (ch === '\\') {
      if (isFinalBlock && i + 1 >= len) unstable.push(baseOffset + i);
      flushText(i);
      textStart = i;
      i++;
      continue;
    }

    // Inline code: matched by an equal-length run of backticks. Content
    // is literal (no nested emphasis inside it).
    if (ch === '`') {
      let run = 1;
      while (i + run < len && str[i + run] === '`') run++;
      let j = i + run;
      let close = -1;
      while (j < len) {
        if (str[j] === '`') {
          let closeRun = 1;
          while (j + closeRun < len && str[j + closeRun] === '`') closeRun++;
          if (closeRun === run) { close = j; break; }
          j += closeRun;
        } else {
          j++;
        }
      }
      if (close !== -1) {
        // If the closing run touches the end of a still-growing block, more
        // backticks could extend it and break the match from the opener on.
        if (isFinalBlock && close + run === len) unstable.push(baseOffset + i);
        flushText(i);
        tokens.push({
          type: 'code',
          text: str.slice(i + run, close),
          start: baseOffset + i + run,
          end: baseOffset + close,
          // Full source extent (including the backtick runs) for stable-cut
          // bookkeeping; `start`/`end` stay on the content for highlights.
          spanEnd: baseOffset + close + run,
        });
        i = close + run;
        textStart = i;
        continue;
      }
      if (isFinalBlock) unstable.push(baseOffset + i);
      flushText(i);
      textStart = i;
      i += run;
      continue;
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      let run = 1;
      while (i + run < len && str[i + run] === ch) run++;
      const before = i > 0 ? str[i - 1] : (prevChar || '');
      const after = i + run < len ? str[i + run] : '';

      const wsBefore = isWhitespace(before);
      const wsAfter = isWhitespace(after);
      const punctBefore = isPunctuation(before);
      const punctAfter = isPunctuation(after);
      const leftFlanking = !wsAfter && (!punctAfter || wsBefore || punctBefore);
      const rightFlanking = !wsBefore && (!punctBefore || wsAfter || punctAfter);

      let canOpen = leftFlanking;
      let canClose = rightFlanking;
      if (ch === '_') {
        // Underscores do not open/close inside words (snake_case).
        canOpen = leftFlanking && (!rightFlanking || punctBefore);
        canClose = rightFlanking && (!leftFlanking || punctAfter);
      }
      // Only ~~text~~ is strikethrough; single tildes stay literal.
      const usable = !(ch === '~' && run !== 2);

      if (usable && (canOpen || canClose)) {
        flushText(i);
        tokens.push({
          type: 'delim',
          char: ch,
          count: run,
          canOpen,
          canClose,
          start: baseOffset + i,
          end: baseOffset + i + run,
        });
        i += run;
        textStart = i;
        continue;
      }
      // Literal run: flush so a trailing run starts its own node.
      flushText(i);
      textStart = i;
      i += run;
      continue;
    }

    i++;
  }

  // A delimiter run touching the end of a growing block could be extended or
  // re-flanked by the next chunk, so that run and anything it encloses are
  // not final yet.
  if (isFinalBlock && len > 0) {
    const last = str[len - 1];
    if (last === '*' || last === '_' || last === '~') {
      let runStart = len - 1;
      while (runStart > 0 && str[runStart - 1] === last) runStart--;
      unstable.push(baseOffset + runStart);
    }
  }

  flushText(len);
  return { tokens, unstable };
}

// Pair delimiter runs into nested style nodes. A closer matches the
// nearest openable run of the same character; two available chars become
// strong, one becomes em (or two tildes become strike). Runs can be
// partially consumed, which makes patterns like `**bold *italic***` work.
function pairDelimiters(tokens, isFinalBlock) {
  let changed = true;
  while (changed) {
    changed = false;
    for (let ci = 0; ci < tokens.length; ci++) {
      const closer = tokens[ci];
      if (closer.type !== 'delim' || !closer.canClose || closer.count <= 0) continue;
      if (closer.char === '~' && closer.count < 2) continue;

      let oi = -1;
      for (let j = ci - 1; j >= 0; j--) {
        const op = tokens[j];
        if (op.type !== 'delim' || op.char !== closer.char || !op.canOpen || op.count <= 0) continue;
        if (closer.char === '~' && op.count < 2) continue;
        oi = j;
        break;
      }
      if (oi === -1) continue;

      const opener = tokens[oi];
      const use = closer.char === '~'
        ? 2
        : (opener.count >= 2 && closer.count >= 2 ? 2 : 1);
      const style = closer.char === '~' ? 'strike' : (use === 2 ? 'strong' : 'em');
      const inner = tokens.slice(oi + 1, ci);
      const styleStart = opener.end - use;
      const styleEnd = closer.start + use;

      opener.count -= use;
      opener.end -= use;
      closer.count -= use;
      closer.start += use;

      const replacement = [];
      if (opener.count > 0) replacement.push(opener);
      replacement.push({ type: 'style', style, children: inner, start: styleStart, end: styleEnd });
      if (closer.count > 0) replacement.push(closer);

      tokens.splice(oi, ci - oi + 1, ...replacement);
      changed = true;
      break;
    }
  }

  // Leftover openers that could still pair with a future closer (only
  // possible at the top level of a still-growing block; delimiters inside a
  // finished style never pair across its boundary).
  let pendingOpen = null;
  const finalize = (list, topLevel) => list.map((token) => {
    if (token.type === 'delim') {
      if (topLevel && isFinalBlock && token.canOpen && token.count > 0) {
        if (pendingOpen === null || token.start < pendingOpen) pendingOpen = token.start;
      }
      return {
        type: 'text',
        text: token.char.repeat(token.count),
        start: token.start,
        end: token.end,
      };
    }
    if (token.type === 'style') {
      return { ...token, children: finalize(token.children, false) };
    }
    return token;
  });
  const nodes = finalize(tokens, true);
  return { nodes, pendingOpen };
}

// Parse one chunk of source. `baseOffset` shifts node offsets into the full
// document, and `prevChar` is the character right before the chunk (needed
// for delimiter flanking when a streaming chunk starts mid-block).
// Returns the nodes plus `stableEnd`: the source offset up to which rendering
// cannot be changed by appending more text.
function parseSegment(source, baseOffset, prevChar, isFinal) {
  const parts = source.split(/(\r?\n[ \t]*\r?\n+)/);
  const nodes = [];
  const unstable = [];
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      nodes.push({
        type: 'text',
        text: part,
        start: baseOffset + offset,
        end: baseOffset + offset + part.length,
      });
    } else {
      const finalBlock = isFinal && i === parts.length - 1;
      const blockStart = baseOffset + offset;
      const tokenized = tokenizeBlock(part, blockStart, i === 0 ? prevChar : '', finalBlock);
      const paired = pairDelimiters(tokenized.tokens, finalBlock);
      if (finalBlock) {
        if (tokenized.unstable.length) unstable.push(...tokenized.unstable);
        if (paired.pendingOpen !== null) unstable.push(paired.pendingOpen);
      }
      nodes.push(...paired.nodes);
    }
    offset += part.length;
  }
  const stableEnd = unstable.length
    ? Math.min(...unstable)
    : baseOffset + source.length;
  return { nodes, stableEnd };
}

// Parse prose into a small tree of text/code/style nodes with source offsets.
export function parseProse(text) {
  const source = String(text ?? '');
  if (!source) return [];
  // Capturing split: odd indexes are blank-line separators. Emphasis is
  // paired per block so it cannot run across a paragraph break.
  return parseSegment(source, 0, '', true).nodes;
}

function normalizeHighlights(textLength, highlights) {
  if (!highlights || !highlights.length) return [];
  const valid = highlights
    .map((h) => ({
      ...h,
      start: Math.max(0, Math.min(textLength, h.start | 0)),
      end: Math.max(0, Math.min(textLength, h.end | 0)),
    }))
    .filter((h) => h.end > h.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const out = [];
  let cursor = 0;
  for (const h of valid) {
    if (h.start < cursor) continue;
    out.push(h);
    cursor = h.end;
  }
  return out;
}

function makeHighlightMark(highlight, text) {
  const mark = document.createElement('mark');
  mark.className = highlight.pending ? 'slop-hit' : 'slop-repaired';
  mark.textContent = text;
  if (highlight.pending) {
    mark.title = `Repairing slop: ${highlight.label || text}`;
  } else if (highlight.original) {
    mark.title = `Replaced "${highlight.original}" → "${highlight.replacement}"`;
  } else {
    mark.title = 'Repaired by slop profile';
  }
  return mark;
}

function appendLeaf(parent, node, highlights) {
  const start = node.start ?? 0;
  const end = node.end ?? start + node.text.length;
  const text = node.text;

  if (!highlights.length || end <= start) {
    parent.appendChild(document.createTextNode(text));
    return;
  }

  let cursor = 0;
  for (const h of highlights) {
    if (h.end <= start || h.start >= end) continue;
    const hs = Math.max(h.start, start) - start;
    const he = Math.min(h.end, end) - start;
    if (he <= cursor || hs >= text.length) continue;
    const from = Math.max(cursor, hs);
    if (from > cursor) parent.appendChild(document.createTextNode(text.slice(cursor, from)));
    const to = Math.max(from, Math.min(text.length, he));
    if (to > from) parent.appendChild(makeHighlightMark(h, text.slice(from, to)));
    cursor = to;
  }
  if (cursor < text.length) parent.appendChild(document.createTextNode(text.slice(cursor)));
}

function renderNodes(parent, nodes, highlights) {
  for (const node of nodes) {
    if (node.type === 'text') {
      if (node.text) appendLeaf(parent, node, highlights);
    } else if (node.type === 'code') {
      const codeEl = document.createElement('code');
      if (node.text) appendLeaf(codeEl, node, highlights);
      parent.appendChild(codeEl);
    } else if (node.type === 'style') {
      const el = document.createElement(STYLE_TAGS[node.style] || 'span');
      renderNodes(el, node.children, highlights);
      parent.appendChild(el);
    }
  }
}

// Per-element incremental render state. While streaming, content arrives by
// appending text; everything before the parser's `stableEnd` is final and its
// DOM nodes are kept, so each tick only re-renders the short unstable tail
// (an open italic phrase, an unclosed code span, a trailing marker) instead
// of rebuilding the whole message.
const renderStates = new WeakMap();

function highlightKey(normalized) {
  if (!normalized.length) return '';
  return JSON.stringify(normalized.map((h) => [
    h.start,
    h.end,
    h.pending ? 1 : 0,
    h.label || '',
    h.original || '',
    h.replacement || '',
  ]));
}

// Count the leading nodes that lie entirely before stableEnd; those children
// can be kept for the next incremental render.
function stableCutState(nodes, stableEnd, baseOffset) {
  let count = 0;
  let cutOffset = baseOffset;
  for (const node of nodes) {
    const nodeEnd = node.spanEnd ?? node.end;
    if (nodeEnd <= stableEnd) {
      count++;
      cutOffset = nodeEnd;
    } else {
      break;
    }
  }
  return { count, cutOffset };
}

// Render formatted prose into el, applying optional slop highlight ranges.
export function renderProse(el, text, highlights = []) {
  const source = String(text ?? '');
  const normalized = normalizeHighlights(source.length, highlights);
  const hkey = highlightKey(normalized);
  const prev = renderStates.get(el);

  if (prev && prev.source === source && prev.hkey === hkey) return;

  // Fast path for plain prose: avoids rebuilding DOM every streaming tick
  // when there is no formatting markup or overlay to draw.
  if (!normalized.length && !SPECIAL_CHARS.test(source)) {
    el.textContent = source;
    renderStates.delete(el);
    return;
  }

  const canReuse = prev
    && prev.hkey === hkey
    && source.length >= prev.source.length
    && source.startsWith(prev.source);

  if (canReuse) {
    // Drop the previously rendered unstable tail, keep the finalized prefix.
    while (el.childNodes.length > prev.keepCount) el.removeChild(el.lastChild);
    const baseOffset = prev.cutOffset;
    const suffix = source.slice(baseOffset);
    const prevChar = baseOffset > 0 ? source[baseOffset - 1] : '';
    const parsed = parseSegment(suffix, baseOffset, prevChar, true);
    const cut = stableCutState(parsed.nodes, parsed.stableEnd, baseOffset);
    const rendered = renderSplit(el, parsed.nodes, cut.count, normalized);
    renderStates.set(el, {
      source,
      hkey,
      keepCount: prev.keepCount + rendered.stableChildren,
      cutOffset: cut.cutOffset,
    });
    return;
  }

  el.textContent = '';
  const parsed = parseSegment(source, 0, '', true);
  const cut = stableCutState(parsed.nodes, parsed.stableEnd, 0);
  const rendered = renderSplit(el, parsed.nodes, cut.count, normalized);
  renderStates.set(el, {
    source,
    hkey,
    keepCount: rendered.stableChildren,
    cutOffset: cut.cutOffset,
  });
}

// Render stable and unstable AST nodes separately so callers can learn how
// many DOM children the stable part produced (a text node split by highlight
// marks becomes several children).
function renderSplit(el, nodes, stableCount, highlights) {
  const stableFrag = document.createDocumentFragment();
  renderNodes(stableFrag, nodes.slice(0, stableCount), highlights);
  const stableChildren = stableFrag.childNodes.length;
  const tailFrag = document.createDocumentFragment();
  renderNodes(tailFrag, nodes.slice(stableCount), highlights);
  el.appendChild(stableFrag);
  el.appendChild(tailFrag);
  return { stableChildren };
}

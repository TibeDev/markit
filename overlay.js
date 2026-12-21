(function () {
  'use strict';
  var HOST_ID = 'markit-host';

  if (document.getElementById(HOST_ID)) return;

  var scriptEl = document.currentScript;
  var scriptSrc = scriptEl && scriptEl.src ? scriptEl.src : '';
  if (!scriptSrc) {
    var scripts = document.querySelectorAll('script[src*="/inject.js"]');
    if (scripts.length) scriptSrc = scripts[scripts.length - 1].src;
  }
  var base = scriptSrc ? new URL(scriptSrc) : new URL(location.href);
  var bridgeOrigin = scriptSrc ? base.origin : 'http://127.0.0.1:7331';
  var projectId = base.searchParams.get('project') || '';
  var token = base.searchParams.get('token') || '';
  var versionId = base.searchParams.get('version') || null;
  var embeddedGallery = base.searchParams.get('gallery') === '1';
  var apiQueue = bridgeOrigin + '/api/projects/' + encodeURIComponent(projectId) + '/queue';

  function apiFetch(url, opts) {
    var o = opts || {};
    var headers = {};
    if (o.headers) {
      for (var key in o.headers) {
        if (Object.prototype.hasOwnProperty.call(o.headers, key)) headers[key] = o.headers[key];
      }
    }
    headers['X-EQ-Token'] = token;
    o.headers = headers;
    return fetch(url, o);
  }

  var galleryFrame = null;
  var boundFrameDoc = null;
  var boundFrameWin = null;
  var pickCursorDoc = document;

  function frameForGallery() {
    if (!embeddedGallery) return null;
    if (!galleryFrame || !galleryFrame.isConnected) galleryFrame = document.getElementById('preview-frame');
    return galleryFrame;
  }

  function isInGalleryFrame(el) {
    var frame = frameForGallery();
    return !!(frame && el && el.ownerDocument && frame.contentDocument === el.ownerDocument);
  }

  function elementRect(el) {
    var r = el.getBoundingClientRect();
    if (!isInGalleryFrame(el)) {
      return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    }
    var frame = frameForGallery();
    var fr = frame.getBoundingClientRect();
    var cw = frame.clientWidth || frame.offsetWidth || 1;
    var ch = frame.clientHeight || frame.offsetHeight || 1;
    var sx = fr.width / cw;
    var sy = fr.height / ch;
    return {
      left: fr.left + r.left * sx,
      top: fr.top + r.top * sy,
      width: r.width * sx,
      height: r.height * sy,
      right: fr.left + r.right * sx,
      bottom: fr.top + r.bottom * sy,
    };
  }

  function clipStyle(v, max) {
    return typeof v === 'string' ? v.slice(0, max || 400) : '';
  }

  function visualStyleFrom(cs) {
    if (!cs) return {};
    var style = {};
    function put(key, val, fallback) {
      if (val && val !== fallback) style[key] = clipStyle(val, 400);
    }
    var hasBorder = false;
    var sides = ['Top', 'Right', 'Bottom', 'Left'];
    var border = [];
    for (var i = 0; i < sides.length; i++) {
      var width = cs['border' + sides[i] + 'Width'];
      var line = width + ' ' + cs['border' + sides[i] + 'Style'] + ' ' + cs['border' + sides[i] + 'Color'];
      border.push(line);
      if (parseFloat(width) > 0) hasBorder = true;
    }
    var bgImage = cs.backgroundImage && cs.backgroundImage !== 'none' ? ' ' + cs.backgroundImage : '';
    put('display', cs.display, 'block');
    put('background', cs.backgroundColor + bgImage, 'rgba(0, 0, 0, 0)');
    if (hasBorder) style.border = clipStyle(border.join('; '), 500);
    put('outline', cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? cs.outlineWidth + ' ' + cs.outlineStyle + ' ' + cs.outlineColor : '', '');
    put('borderRadius', cs.borderRadius, '0px');
    put('boxShadow', cs.boxShadow, 'none');
    put('filter', cs.filter, 'none');
    put('backdropFilter', cs.backdropFilter, 'none');
    put('opacity', cs.opacity, '1');
    put('overflow', cs.overflow, 'visible');
    return style;
  }

  function visualPseudo(el) {
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    if (!win) return null;
    var out = {};
    ['::before', '::after'].forEach(function (name) {
      var cs = win.getComputedStyle(el, name);
      if (!cs || !cs.content || cs.content === 'none' || cs.content === 'normal') return;
      var style = visualStyleFrom(cs);
      if (Object.keys(style).length) out[name] = style;
    });
    return Object.keys(out).length ? out : null;
  }

  function hasVisibleStyle(style) {
    return !!(
      style.background ||
      style.border ||
      style.outline ||
      style.borderRadius ||
      style.boxShadow ||
      style.filter ||
      style.backdropFilter ||
      (style.opacity && style.opacity !== '1')
    );
  }

  function visualContext(el) {
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    if (!win) return null;
    var visual = { style: visualStyleFrom(win.getComputedStyle(el)) };
    var pseudo = visualPseudo(el);
    if (pseudo) visual.pseudo = pseudo;
    var descendants = [];
    var nodes = el.querySelectorAll ? el.querySelectorAll('*') : [];
    for (var i = 0; i < nodes.length && i < 800 && descendants.length < 30; i++) {
      var node = nodes[i];
      if (node.id === HOST_ID || (node.closest && node.closest('#' + HOST_ID))) continue;
      if (node.getClientRects && node.getClientRects().length === 0) continue;
      var style = visualStyleFrom(win.getComputedStyle(node));
      if (!hasVisibleStyle(style)) continue;
      var item = {
        selector: selectorFor(node),
        tag: /svg/i.test(node.namespaceURI || '') ? node.tagName : node.tagName.toLowerCase(),
        id: node.id || '',
        classes: node.classList ? Array.prototype.slice.call(node.classList) : [],
        style: style,
      };
      var childPseudo = visualPseudo(node);
      if (childPseudo) item.pseudo = childPseudo;
      descendants.push(item);
    }
    if (descendants.length) visual.descendants = descendants;
    return visual;
  }

  function pointerPoint(e) {
    var frame = frameForGallery();
    if (frame && e && e.target && isInGalleryFrame(e.target)) {
      var fr = frame.getBoundingClientRect();
      var cw = frame.clientWidth || frame.offsetWidth || 1;
      var ch = frame.clientHeight || frame.offsetHeight || 1;
      return { x: fr.left + e.clientX * (fr.width / cw), y: fr.top + e.clientY * (fr.height / ch) };
    }
    return { x: e.clientX, y: e.clientY };
  }

  function activePickDocument() {
    var frame = frameForGallery();
    if (!frame) return document;
    try {
      return frame.contentDocument || null;
    } catch (e) {
      return null;
    }
  }

  function activeVersionId() {
    if (embeddedGallery && window.__markitGalleryVersionId) return window.__markitGalleryVersionId;
    return versionId || null;
  }

  function cssEscapeIdent(s) {
    if (window.CSS && typeof CSS.escape === 'function') return CSS.escape(s);
    return String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function isUniqueId(el) {
    if (!el || !el.id) return false;
    try {
      var doc = el.ownerDocument || document;
      return doc.querySelectorAll('#' + cssEscapeIdent(el.id)).length === 1;
    } catch (e) {
      return false;
    }
  }

  function segment(el) {
    var tag = el.tagName;
    if (!/svg/i.test(el.namespaceURI || '')) tag = tag.toLowerCase();
    if (!el.parentElement) return tag;
    var same = [];
    var kids = el.parentElement.children;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].tagName === el.tagName) same.push(kids[i]);
    }
    if (same.length <= 1) return tag;
    return tag + ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
  }

  function selectorFor(el) {
    if (isUniqueId(el)) return '#' + cssEscapeIdent(el.id);
    var rootDoc = el.ownerDocument || document;
    var parts = [];
    var cur = el;
    while (cur && parts.length < 10) {
      if (cur !== el && isUniqueId(cur)) {
        parts.unshift('#' + cssEscapeIdent(cur.id));
        break;
      }
      parts.unshift(segment(cur));
      if (cur === rootDoc.body) break;
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function fullPath(el) {
    var parts = [];
    var cur = el;
    while (cur) {
      parts.unshift(segment(cur));
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function classListFor(el) {
    if (el.classList && el.classList.length) return Array.prototype.slice.call(el.classList);
    if (el.getAttribute && el.getAttribute('class')) return el.getAttribute('class').split(/\s+/).filter(Boolean);
    return [];
  }

  function sortedClassesFor(el) {
    return classListFor(el).slice().sort();
  }

  function layoutSnapshot(el) {
    var doc = el.ownerDocument || document;
    var win = doc.defaultView || window;
    var cs;
    try {
      cs = win.getComputedStyle(el);
    } catch (e) {
      return null;
    }
    var self = {
      display: cs.display,
      position: cs.position,
      float: cs.cssFloat || cs.float || 'none',
      margin: cs.margin,
      flex: cs.flex,
      flexGrow: cs.flexGrow,
      flexShrink: cs.flexShrink,
      flexBasis: cs.flexBasis,
      gridRow: cs.gridRow,
      gridColumn: cs.gridColumn,
      gridArea: cs.gridArea,
      alignSelf: cs.alignSelf,
      justifySelf: cs.justifySelf,
      order: cs.order,
    };
    if (cs.width && cs.width !== 'auto') self.width = cs.width;
    if (cs.height && cs.height !== 'auto') self.height = cs.height;
    var parentEl = el.parentElement;
    var parent = null;
    var siblings = { count: 0, onlyChild: true };
    if (parentEl) {
      var pcs = null;
      try {
        pcs = win.getComputedStyle(parentEl);
      } catch (e) {}
      var childCount = parentEl.children ? parentEl.children.length : 0;
      parent = {
        selector: selectorFor(parentEl),
        tag: /svg/i.test(parentEl.namespaceURI || '') ? parentEl.tagName : parentEl.tagName.toLowerCase(),
        classes: classListFor(parentEl),
        childCount: childCount,
      };
      if (pcs) {
        parent.display = pcs.display;
        parent.flexDirection = pcs.flexDirection;
        parent.flexWrap = pcs.flexWrap;
        parent.gridTemplateColumns = pcs.gridTemplateColumns;
        parent.gridTemplateRows = pcs.gridTemplateRows;
        parent.gap = pcs.gap;
        parent.alignItems = pcs.alignItems;
        parent.justifyContent = pcs.justifyContent;
        parent.position = pcs.position;
      }
      siblings = { count: Math.max(0, childCount - 1), onlyChild: childCount === 1 };
    }
    return { self: self, parent: parent, siblings: siblings };
  }

  function deleteAllInfo(el) {
    var doc = el.ownerDocument || document;
    var sorted = sortedClassesFor(el);
    var tag = /svg/i.test(el.namespaceURI || '') ? el.tagName : el.tagName.toLowerCase();
    var selector = tag;
    for (var i = 0; i < sorted.length; i++) selector += '.' + cssEscapeIdent(sorted[i]);
    var nodes;
    try {
      nodes = doc.querySelectorAll(selector);
    } catch (e) {
      nodes = doc.getElementsByTagName(tag);
    }
    var targetClasses = sorted.join(' ');
    var matches = [];
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      if (node === host || (host.contains && host.contains(node))) continue;
      var nodeTag = /svg/i.test(node.namespaceURI || '') ? node.tagName : node.tagName.toLowerCase();
      if (nodeTag !== tag) continue;
      if (sortedClassesFor(node).join(' ') !== targetClasses) continue;
      matches.push(node);
    }
    return { tag: tag, classes: sorted, count: matches.length };
  }

  function fingerprint(el, withContext) {
    var rect = elementRect(el);
    var attrs = {};
    var wanted = ['role', 'title', 'name', 'type', 'href', 'src', 'alt'];
    var dataCount = 0;
    if (el.attributes) {
      for (var i = 0; i < el.attributes.length; i++) {
        var a = el.attributes[i];
        if (a.name.indexOf('data-') === 0 && dataCount < 20) { dataCount++; attrs[a.name] = a.value.slice(0, 200); }
      }
    }
    wanted.forEach(function (name) {
      var v = el.getAttribute(name);
      if (v !== null && v !== '') attrs[name] = v;
    });
    var classes = classListFor(el);
    var ownText = '';
    if (el.childNodes) {
      for (var c = 0; c < el.childNodes.length; c++) {
        if (el.childNodes[c].nodeType === 3) ownText += el.childNodes[c].nodeValue;
      }
    }
    ownText = (ownText || el.textContent || '').trim().slice(0, 120);
    var fp = {
      selector: selectorFor(el),
      tag: /svg/i.test(el.namespaceURI || '') ? el.tagName : el.tagName.toLowerCase(),
      id: el.id || '',
      classes: classes,
      text: ownText,
      attrs: attrs,
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      path: [fullPath(el)],
    };
    if (withContext) {
      var layout = layoutSnapshot(el);
      if (layout) fp.layout = layout;
      fp.visual = visualContext(el);
    }
    return fp;
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function relTime(iso) {
    var t = Date.parse(iso);
    if (!t) return '';
    var diff = Date.now() - t;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    return Math.floor(diff / 86400000) + 'd ago';
  }

  var ICONS = {
    edit: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    trash: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
    text: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/></svg>',
    list: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>',
    refresh: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    close: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    check: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 6 9 17l-5-5"/></svg>',
    markit: '<svg class="ic" width="24" height="24" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true" focusable="false"><path d="M28 104V28h76v32H60v44Z"/><path d="M152 28h76v76h-32V60h-44Z"/><path d="M28 152v76h76v-32H60v-44Z"/><path d="M228 152v76h-76v-32h44v-44Z"/><rect x="92" y="92" width="72" height="72" rx="12"/></svg>',
  };

  var host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText =
    'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
  var shadow = host.attachShadow({ mode: 'open' });
  if (embeddedGallery) host.classList.add('embedded-gallery');
  shadow.innerHTML =
    `<style>/*__THEME_CSS__*/
/*__OVERLAY_CSS__*/</style>
<div id="hl" hidden></div><div id="tip" hidden></div>
<div id="cluster">
<button id="eq-queue-pill" type="button" title="Queue" aria-expanded="false" aria-controls="panel">${ICONS.list}<span>Queue</span><span id="eq-pill-count">0</span></button>
<span id="eq-ballWrap"><button id="eq-ball" type="button" title="markit — pick an element" aria-label="markit: pick an element" aria-pressed="false">${ICONS.markit}</button><span id="eq-badge" hidden>0</span></span>
</div>
<div id="sel" role="dialog" aria-label="Edit or delete element" hidden>
<div id="actRow"><button id="eq-act-edit" type="button" title="Edit" aria-label="Edit">${ICONS.edit}<span>Edit</span></button><button id="eq-act-delete" type="button" title="Delete" aria-label="Delete">${ICONS.trash}<span>Delete</span></button><button id="eq-act-text" type="button" title="Edit text" aria-label="Edit text">${ICONS.text}<span>Text</span></button><button id="eq-act-delete-all" type="button" title="Delete all matching elements" aria-label="Delete all matching elements">${ICONS.trash}<span>Delete all</span></button></div>
<div id="editBlock" hidden><textarea id="note" rows="3" aria-label="Describe the change" placeholder="Describe the change… (Enter to queue)"></textarea></div>
<div id="err" role="alert" hidden></div>
</div>
<div id="panel" role="dialog" aria-label="Queue" hidden>
<div id="head"><strong>Queue</strong><span id="conn" aria-live="polite">connecting…</span><button id="refresh" type="button" title="Refresh" aria-label="Refresh">${ICONS.refresh}</button><button id="close" type="button" title="Close queue" aria-label="Close queue">${ICONS.close}</button></div>
<div id="panelErr" role="alert" hidden></div>
<div id="list"></div>
<div id="hint" class="meta">Queued tasks apply automatically when a drain command is configured. Without one, ask an agent to drain Markit.</div>
</div>`;
  (document.body || document.documentElement).appendChild(host);

  function $(sel) {
    return shadow.querySelector(sel);
  }
  var panel = $('#panel');
  var hl = $('#hl');
  var tip = $('#tip');
  var connEl = $('#conn');
  var errEl = $('#err');
  var panelErrEl = $('#panelErr');
  var listEl = $('#list');
  var selEl = $('#sel');
  var noteEl = $('#note');
  var ballEl = $('#eq-ball');
  var queuePill = $('#eq-queue-pill');
  var pillCountEl = $('#eq-pill-count');
  var badgeEl = $('#eq-badge');
  var actEditEl = $('#eq-act-edit');
  var actDelEl = $('#eq-act-delete');
  var actTextEl = $('#eq-act-text');
  var actDelAllEl = $('#eq-act-delete-all');
  var editBlockEl = $('#editBlock');
  var actRowEl = $('#actRow');

  var pickMode = false;
  var selected = null;
  var selTargetEl = null;
  var deleteAllMatch = null;
  var inlineEdit = null;
  var submitting = false;
  var prevCursor = '';
  var editingTaskId = null;
  var lastRunN = 0;
  var finishTimer = null;
  var loadSeq = 0;
  var pollTimer = null;
  var lastTipEl = null;
  var lastTipText = '';
  var lastListSig = '';
  var knownTaskIds = {};
  var lastCount = -1;
  var reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function prefersReducedMotion() {
    return !!(reduceQuery && reduceQuery.matches);
  }

  function bumpEl(el) {
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
  }

  function showPop(el) {
    if (el._hideTimer) {
      clearTimeout(el._hideTimer);
      el._hideTimer = 0;
    }
    if (el.hidden) {
      el.hidden = false;
      void el.offsetWidth;
    }
    el.classList.add('open');
  }

  function hidePop(el) {
    if (el.hidden) return;
    el.classList.remove('open');
    if (prefersReducedMotion()) {
      if (el._hideTimer) {
        clearTimeout(el._hideTimer);
        el._hideTimer = 0;
      }
      el.hidden = true;
      return;
    }
    if (el._hideTimer) clearTimeout(el._hideTimer);
    el._hideTimer = setTimeout(function () {
      el.hidden = true;
      el._hideTimer = 0;
    }, 190);
  }

  function showError(msg) {
    if (msg) {
      errEl.textContent = msg;
      errEl.hidden = false;
    } else {
      errEl.hidden = true;
      errEl.textContent = '';
    }
  }

  function setConn(ok, text, mode) {
    connEl.textContent = text || (ok ? 'bridge connected' : 'bridge unreachable');
    connEl.style.color = mode === 'run' ? 'var(--accent-strong)' : ok ? 'var(--success)' : 'var(--destructive)';
  }

  function showPanelError(msg) {
    if (msg) {
      panelErrEl.textContent = msg;
      panelErrEl.hidden = false;
    } else {
      panelErrEl.hidden = true;
      panelErrEl.textContent = '';
    }
  }

  function flashDone() {
    ballEl.classList.remove('running');
    ballEl.classList.add('finished');
    ballEl.innerHTML = ICONS.check;
    if (finishTimer) clearTimeout(finishTimer);
    finishTimer = setTimeout(function () {
      ballEl.classList.remove('finished');
      ballEl.innerHTML = ICONS.markit;
    }, 2500);
  }

  function setCount(n, runN) {
    var changed = lastCount !== -1 && lastCount !== n;
    lastCount = n;
    pillCountEl.textContent = String(n);
    ballEl.setAttribute('aria-label', n > 0 ? 'markit, ' + n + ' queued task' + (n > 1 ? 's' : '') : 'markit');
    lastRunN = runN || 0;
    var runningNow = lastRunN > 0;
    ballEl.classList.toggle('running', runningNow);
    queuePill.classList.toggle('running', runningNow);
    badgeEl.classList.toggle('run', runningNow);
    if (n > 0) {
      badgeEl.hidden = false;
      badgeEl.textContent = n > 99 ? '99+' : String(n);
    } else {
      badgeEl.hidden = true;
    }
    if (changed) {
      bumpEl(pillCountEl);
      if (n > 0) bumpEl(badgeEl);
    }
  }

  function stopPick() {
    pickMode = false;
    ballEl.classList.remove('active');
    ballEl.setAttribute('aria-pressed', 'false');
    hl.hidden = true;
    tip.hidden = true;
    lastTipEl = null;
    lastTipText = '';
    if (pickCursorDoc && pickCursorDoc.documentElement) pickCursorDoc.documentElement.style.cursor = prevCursor || '';
    pickCursorDoc = document;
  }

  function startPick() {
    var doc = activePickDocument();
    if (!doc) return;
    pickMode = true;
    ballEl.classList.add('active');
    ballEl.setAttribute('aria-pressed', 'true');
    queuePill.setAttribute('aria-expanded', 'false');
    hidePop(panel);
    hidePop(selEl);
    pickCursorDoc = doc;
    prevCursor = doc.documentElement ? doc.documentElement.style.cursor : '';
    if (doc.documentElement) doc.documentElement.style.cursor = 'crosshair';
  }

  function openPanel() {
    stopPick();
    hidePop(selEl);
    showPop(panel);
    queuePill.setAttribute('aria-expanded', 'true');
    loadQueue();
    $('#close').focus();
  }

  function closePanel() {
    hidePop(panel);
    queuePill.setAttribute('aria-expanded', 'false');
    if (selected) {
      showPop(selEl);
      if (selTargetEl) positionSel(selTargetEl);
    }
  }

  function inHost(e) {
    if (!e.composedPath) return e.target === host;
    return e.composedPath().indexOf(host) >= 0;
  }

  function onMouseOver(e) {
    if (inlineEdit || !pickMode || inHost(e)) return;
    var el = e.target;
    if (!el || el.nodeType !== 1) return;
    var r = elementRect(el);
    hl.hidden = false;
    hl.style.left = r.left - 2 + 'px';
    hl.style.top = r.top - 2 + 'px';
    hl.style.width = Math.max(0, r.width) + 'px';
    hl.style.height = Math.max(0, r.height) + 'px';
    tip.hidden = false;
    if (el === lastTipEl) {
      tip.textContent = lastTipText;
    } else {
      var fp = fingerprint(el);
      lastTipEl = el;
      lastTipText =
        fp.tag + (fp.id ? '#' + fp.id : '') + (fp.text ? ' — ' + fp.text.slice(0, 40) : '') + ' · ' + fp.selector;
      tip.textContent = lastTipText;
    }
    var pt = pointerPoint(e);
    var x = Math.min(pt.x + 14, window.innerWidth - 330);
    var y = Math.min(pt.y + 14, window.innerHeight - 60);
    tip.style.left = Math.max(4, x) + 'px';
    tip.style.top = Math.max(4, y) + 'px';
  }

  function onClick(e) {
    if (inlineEdit || !pickMode || inHost(e)) return;
    e.preventDefault();
    e.stopPropagation();
    var el = e.target;
    if (el && el.nodeType !== 1) el = el.parentElement;
    if (!el) return;
    select(el);
  }

  function onReposition() {
    if (selTargetEl && !selEl.hidden) positionSel(selTargetEl);
  }

  function onKeyDown(e) {
    if (inlineEdit) return;
    if (e.key !== 'Escape') return;
    if (selEl.classList.contains('open')) {
      selected = null;
      selTargetEl = null;
      deleteAllMatch = null;
      noteEl.value = '';
      hidePop(selEl);
      showError('');
      startPick();
    } else if (panel.classList.contains('open')) {
      closePanel();
    } else if (pickMode) {
      stopPick();
    }
  }

  function showChoice() {
    selEl.classList.add('choice');
    actRowEl.hidden = false;
    editBlockEl.hidden = true;
  }

  function showEdit() {
    selEl.classList.remove('choice');
    actRowEl.hidden = true;
    editBlockEl.hidden = false;
    if (selTargetEl) positionSel(selTargetEl);
    noteEl.focus();
  }

  function isFormControl(el) {
    var tag = el && el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function isTextControl(el) {
    var tag = el && el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    var type = (el.getAttribute('type') || 'text').toLowerCase();
    return ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].indexOf(type) >= 0;
  }

  function onInlineDocKeyDown(e) {
    if (!inlineEdit) return;
    var t = e.target;
    if (!(t === inlineEdit.el || (inlineEdit.el.contains && inlineEdit.el.contains(t)))) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      finishInlineEdit(true);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finishInlineEdit(false);
      return;
    }
    e.stopPropagation();
  }

  function onInlineDocClick(e) {
    if (inlineEdit) e.stopPropagation();
  }

  function onInlineBlur() {
    if (inlineEdit) finishInlineEdit(true);
  }

  function onInlineInput() {
    if (!inlineEdit) return;
    inlineEdit.current = inlineEdit.isForm ? inlineEdit.el.value : inlineEdit.el.textContent || '';
  }

  function startInlineEdit() {
    if (!selected || !selTargetEl || inlineEdit || submitting) return;
    var el = selTargetEl;
    var editDoc = el.ownerDocument || document;
    showError('');
    if (isFormControl(el) && !isTextControl(el)) {
      showError('Text editing is not supported for this form control.');
      return;
    }
    if (isTextControl(el)) {
      inlineEdit = { el: el, doc: editDoc, isForm: true, original: el.value, current: el.value };
      el.addEventListener('blur', onInlineBlur);
      el.addEventListener('input', onInlineInput);
      editDoc.addEventListener('keydown', onInlineDocKeyDown, true);
      editDoc.addEventListener('click', onInlineDocClick, true);
      hidePop(selEl);
      try {
        el.focus();
        if (typeof el.select === 'function') el.select();
        else if (typeof el.setSelectionRange === 'function') el.setSelectionRange(0, el.value.length);
      } catch (e) {}
      return;
    }
    if (el.children && el.children.length > 0) {
      showError('Text editing is not supported for elements with nested markup.');
      return;
    }
    var hadAttr = el.hasAttribute('contenteditable');
    var prevAttr = hadAttr ? el.getAttribute('contenteditable') : null;
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    inlineEdit = {
      el: el,
      doc: editDoc,
      isForm: false,
      original: el.textContent || '',
      current: el.textContent || '',
      hadAttr: hadAttr,
      prevAttr: prevAttr,
    };
    el.addEventListener('blur', onInlineBlur);
    el.addEventListener('input', onInlineInput);
    editDoc.addEventListener('keydown', onInlineDocKeyDown, true);
    editDoc.addEventListener('click', onInlineDocClick, true);
    hidePop(selEl);
    try {
      el.focus();
      var range = editDoc.createRange();
      range.selectNodeContents(el);
      var selection = editDoc.defaultView ? editDoc.defaultView.getSelection() : window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } catch (e) {}
  }

  function finishInlineEdit(save) {
    if (!inlineEdit) return;
    var edit = inlineEdit;
    inlineEdit = null;
    var el = edit.el;
    el.removeEventListener('blur', onInlineBlur);
    el.removeEventListener('input', onInlineInput);
    if (edit.doc) {
      edit.doc.removeEventListener('keydown', onInlineDocKeyDown, true);
      edit.doc.removeEventListener('click', onInlineDocClick, true);
    }
    var newText = save ? (edit.isForm ? el.value : el.textContent || '') : edit.original;
    if (edit.isForm) {
      el.value = newText;
    } else {
      if (edit.hadAttr) el.setAttribute('contenteditable', edit.prevAttr === null ? '' : edit.prevAttr);
      else el.removeAttribute('contenteditable');
      el.textContent = newText;
    }
    if (!save || newText === edit.original) {
      if (selected && selTargetEl) {
        showPop(selEl);
        positionSel(selTargetEl);
      }
      return;
    }
    sendTask(
      { action: 'text', value: newText, note: 'Change text to "' + newText + '"' },
      ' The page text is updated; try again when the bridge is back.'
    );
  }

  function positionSel(el) {
    var r = elementRect(el);
    var w = Math.min(selEl.classList.contains('choice') ? 300 : 340, window.innerWidth - 24);
    var h = selEl.offsetHeight || 180;
    var top = r.bottom + 8;
    if (top + h > window.innerHeight - 8) top = r.top - h - 8;
    if (top < 8) top = 8;
    var left = r.left;
    var maxLeft = window.innerWidth - w - 8;
    if (left > maxLeft) left = maxLeft;
    if (left < 8) left = 8;
    selEl.style.left = left + 'px';
    selEl.style.top = top + 'px';
  }

  function updateDeleteAllButton(info) {
    var n = info && typeof info.count === 'number' ? info.count : 0;
    var label = 'Delete all ' + n + ' matching element' + (n === 1 ? '' : 's');
    actDelAllEl.title = label;
    actDelAllEl.setAttribute('aria-label', label);
  }

  function select(el) {
    selected = fingerprint(el, true);
    selTargetEl = el;
    deleteAllMatch = deleteAllInfo(el);
    updateDeleteAllButton(deleteAllMatch);
    showChoice();
    stopPick();
    hidePop(panel);
    showPop(selEl);
    positionSel(el);
    showError('');
    actEditEl.focus();
  }

  function renderTasks(tasks) {
    var sig = tasks.map(function (t) {
      return [
        t.id, t.status, t.note, t.value || '', t.kind || '', t.action || '', t.createdAt || '',
        relTime(t.createdAt), t.versionId || '', t.agentNote || '',
        t.element && t.element.selector ? t.element.selector : '',
      ].join('\u0001');
    }).join('\u0002');
    if (sig === lastListSig) return;
    lastListSig = sig;
    listEl.innerHTML = '';
    if (!tasks.length) {
      knownTaskIds = {};
      var empty = document.createElement('div');
      empty.className = 'meta empty';
      empty.textContent = 'Queue empty.';
      listEl.appendChild(empty);
      return;
    }
    var nextKnown = {};
    tasks.forEach(function (t) {
      var isNew = !knownTaskIds[t.id];
      nextKnown[t.id] = true;
      var wrap = document.createElement('div');
      wrap.className = 'task' + (isNew ? ' enter' : '');
      var html =
        '<div><span class="pill ' + esc(t.status) + '">' + esc(t.status === 'claimed' ? 'processing' : t.status) + '</span> ' +
        '<span class="meta">' + esc(relTime(t.createdAt)) + (t.versionId ? ' · v ' + esc(t.versionId) : '') + ' · ' + esc(t.kind || 'edit') + (t.action && t.action !== 'edit' ? ' · ' + esc(t.action) : '') + '</span></div>' +
        '<div class="note">' + esc(t.note) + '</div>' +
        '<div class="meta">' + esc(t.element && t.element.selector ? t.element.selector : '') + '</div>';
      if (t.status === 'failed' && t.agentNote) {
        html += '<div class="fail">' + esc(t.agentNote) + '</div>';
      }
      wrap.innerHTML = html;
      if (t.status === 'queued') {
        var acts = document.createElement('div');
        acts.className = 'acts';
        var editBtn = document.createElement('button');
        editBtn.innerHTML = ICONS.edit;
        editBtn.title = 'Edit note';
        editBtn.setAttribute('aria-label', 'Edit note');
        var delBtn = document.createElement('button');
        delBtn.innerHTML = ICONS.trash;
        delBtn.title = 'Delete task';
        delBtn.setAttribute('aria-label', 'Delete task');
        editBtn.addEventListener('click', function () {
          startEdit(wrap, t);
        });
        delBtn.addEventListener('click', function () {
          deleteTask(t.id);
        });
        acts.appendChild(editBtn);
        acts.appendChild(delBtn);
        wrap.appendChild(acts);
      }
      listEl.appendChild(wrap);
    });
    knownTaskIds = nextKnown;
  }

  function startEdit(wrap, t) {
    if (editingTaskId) return;
    var noteDiv = wrap.querySelector('.note');
    var old = t.note;
    editingTaskId = t.id;
    lastListSig = '';
    var origActs = wrap.querySelector('.acts');
    if (origActs) origActs.hidden = true;
    noteDiv.innerHTML = '';
    var ta = document.createElement('textarea');
    ta.rows = 3;
    ta.setAttribute('aria-label', 'Edit note');
    ta.value = old;
    var save = document.createElement('button');
    save.innerHTML = ICONS.check;
    save.title = 'Save';
    save.setAttribute('aria-label', 'Save');
    var cancel = document.createElement('button');
    cancel.innerHTML = ICONS.close;
    cancel.title = 'Cancel';
    cancel.setAttribute('aria-label', 'Cancel');
    var row = document.createElement('div');
    row.className = 'acts';
    row.appendChild(save);
    row.appendChild(cancel);
    noteDiv.appendChild(ta);
    noteDiv.appendChild(row);
    ta.focus();
    cancel.addEventListener('click', function () {
      editingTaskId = null;
      loadQueue();
    });
    save.addEventListener('click', function () {
      var v = ta.value.trim();
      if (!v) {
        showPanelError('Note required.');
        return;
      }
      apiFetch(apiQueue + '/' + encodeURIComponent(t.id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: v }),
      })
        .then(function (r) {
          return r.json().then(function (d) {
            if (!r.ok) throw new Error(d.error || 'save failed');
            return d;
          });
        })
        .then(function () {
          editingTaskId = null;
          showPanelError('');
          loadQueue();
        })
        .catch(function (err) {
          showPanelError('Could not save note: ' + err.message + ' (kept your text)');
        });
    });
  }

  function deleteTask(id) {
    apiFetch(apiQueue + '/' + encodeURIComponent(id), { method: 'DELETE' })
      .then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) throw new Error(d.error || 'delete failed');
          return d;
        });
      })
      .then(function () {
        return loadQueue();
      })
      .catch(function (err) {
        showPanelError('Could not delete task: ' + err.message);
      });
  }

  function loadQueue() {
    if (!projectId || !token) {
      setConn(false, !projectId ? 'missing project id in inject URL' : 'missing token in inject URL');
      setCount(0);
      return Promise.resolve();
    }
    var mySeq = ++loadSeq;
    return apiFetch(apiQueue)
      .then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) {
            var err = new Error(d.error || 'queue load failed');
            err.fromServer = true;
            throw err;
          }
          return d;
        });
      })
      .then(function (tasks) {
        if (mySeq !== loadSeq) return;
        var list = (Array.isArray(tasks) ? tasks : []).filter(function (t) { return t.status !== 'done'; });
        if (!editingTaskId) renderTasks(list);
        var claimedN = list.filter(function (t) { return t.status === 'claimed'; }).length;
        var queuedN = list.filter(function (t) { return t.status === 'queued'; }).length;
        var wasRunning = lastRunN > 0;
        setCount(queuedN + claimedN, claimedN);
        if (claimedN) setConn(true, 'processing ' + claimedN + ' task' + (claimedN > 1 ? 's' : '') + '…', 'run');
        else setConn(true, 'bridge connected · ' + bridgeOrigin);
        if (wasRunning && claimedN === 0 && queuedN === 0) flashDone();
      })
      .catch(function (err) {
        if (mySeq !== loadSeq) return;
        setConn(false, (err.fromServer ? 'bridge error: ' : 'bridge unreachable: ') + err.message);
      });
  }

  $('#refresh').addEventListener('click', loadQueue);

  ballEl.addEventListener('click', function () {
    if (pickMode) {
      stopPick();
      return;
    }
    selected = null;
    deleteAllMatch = null;
    noteEl.value = '';
    showError('');
    startPick();
  });
  queuePill.addEventListener('click', function () {
    if (panel.classList.contains('open')) closePanel();
    else openPanel();
  });
  actEditEl.addEventListener('click', function () {
    showEdit();
  });
  actDelEl.addEventListener('click', function () {
    submitTask(true);
  });
  actTextEl.addEventListener('click', function () {
    startInlineEdit();
  });
  actDelAllEl.addEventListener('click', function () {
    if (!selected || submitting || !deleteAllMatch) return;
    sendTask({ action: 'delete-all', note: 'Delete all matching elements', match: deleteAllMatch });
  });
  function submitTask(isDelete) {
    if (!selected || submitting) return;
    var note = isDelete ? 'Delete this element' : noteEl.value.trim();
    if (!isDelete && !note) {
      showError('Write a short note first.');
      noteEl.focus();
      return;
    }
    sendTask(
      { action: isDelete ? 'delete' : 'edit', note: note },
      ' Your note and selection are kept.'
    );
  }
  function sendTask(payload, keepMessage) {
    if (!selected || submitting) return;
    var body = {
      note: payload.note,
      url: location.href,
      versionId: activeVersionId(),
      kind: 'edit',
      action: payload.action,
      element: selected,
    };
    if (payload.action === 'text') body.value = payload.value;
    if (payload.match) body.match = payload.match;
    submitting = true;
    apiFetch(apiQueue, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) {
            var err = new Error(d.error || 'submit failed');
            err.fromServer = true;
            throw err;
          }
          return d;
        });
      })
      .then(function () {
        submitting = false;
        selected = null;
        selTargetEl = null;
        deleteAllMatch = null;
        noteEl.value = '';
        hidePop(selEl);
        showError('');
        setConn(true, 'bridge connected · ' + bridgeOrigin);
        loadQueue();
      })
      .catch(function (err) {
        submitting = false;
        if (!selEl.classList.contains('open')) {
          showPop(selEl);
          if (selTargetEl) positionSel(selTargetEl);
        }
        if (err.fromServer) {
          setConn(false, 'bridge error: ' + err.message);
          showError(err.message + (keepMessage || ''));
        } else {
          setConn(false, 'bridge unreachable: ' + err.message);
          showError('Could not reach bridge: ' + err.message + '.' + (keepMessage || '') + ' Try again when the bridge is back.');
        }
      });
  }
  noteEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitTask(false);
    }
  });

  $('#close').addEventListener('click', function () {
    closePanel();
  });

  function unbindGalleryFrame() {
    if (boundFrameDoc) {
      try {
        boundFrameDoc.removeEventListener('mouseover', onMouseOver, true);
        boundFrameDoc.removeEventListener('click', onClick, true);
        boundFrameDoc.removeEventListener('keydown', onKeyDown, true);
      } catch (e) {}
    }
    if (boundFrameWin) {
      try {
        boundFrameWin.removeEventListener('scroll', onReposition, true);
      } catch (e) {}
    }
    boundFrameDoc = null;
    boundFrameWin = null;
  }

  function resetGallerySelection() {
    inlineEdit = null;
    selected = null;
    selTargetEl = null;
    deleteAllMatch = null;
    hidePop(selEl);
    stopPick();
    showError('');
  }

  function bindGalleryFrame() {
    var frame = frameForGallery();
    if (!frame) return;
    var doc = null;
    var win = null;
    try {
      doc = frame.contentDocument;
      win = frame.contentWindow;
    } catch (e) {
      return;
    }
    if (!doc) return;
    if (boundFrameDoc === doc) return;
    unbindGalleryFrame();
    boundFrameDoc = doc;
    boundFrameWin = win;
    doc.addEventListener('mouseover', onMouseOver, true);
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKeyDown, true);
    if (win) win.addEventListener('scroll', onReposition, true);
  }

  if (embeddedGallery) {
    var gFrame = frameForGallery();
    if (gFrame) {
      gFrame.addEventListener('load', function () {
        resetGallerySelection();
        bindGalleryFrame();
      });
      bindGalleryFrame();
      if (typeof ResizeObserver === 'function') {
        try {
          new ResizeObserver(onReposition).observe(gFrame);
        } catch (e) {}
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
  } else {
    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onReposition, true);
  }
  window.addEventListener('resize', onReposition);

  loadQueue();
  pollTimer = setInterval(loadQueue, 3000);
})();

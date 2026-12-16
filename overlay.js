(function () {
  'use strict';
  var HOST_ID = 'markit-host';

  var existing = document.getElementById(HOST_ID);
  if (existing) {
    if (typeof existing.__eqCleanup === 'function') existing.__eqCleanup();
    existing.remove();
    return;
  }

  var scriptEl = document.currentScript;
  var scriptSrc = scriptEl && scriptEl.src ? scriptEl.src : '';
  if (!scriptSrc) {
    var scripts = document.querySelectorAll('script[src*="/inject.js"]');
    if (scripts.length) scriptSrc = scripts[scripts.length - 1].src;
  }
  var base = scriptSrc ? new URL(scriptSrc) : new URL(location.href);
  var bridgeOrigin = scriptSrc ? base.origin : 'http://127.0.0.1:7331';
  var projectId = base.searchParams.get('project') || '';
  var versionId = base.searchParams.get('version') || null;
  var apiQueue = bridgeOrigin + '/api/projects/' + encodeURIComponent(projectId) + '/queue';
  var apiDrain = bridgeOrigin + '/api/projects/' + encodeURIComponent(projectId) + '/drain';

  function cssEscapeIdent(s) {
    if (window.CSS && typeof CSS.escape === 'function') return CSS.escape(s);
    return String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function isUniqueId(el) {
    if (!el || !el.id) return false;
    try {
      return document.querySelectorAll('#' + cssEscapeIdent(el.id)).length === 1;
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
    var parts = [];
    var cur = el;
    while (cur && parts.length < 10) {
      if (cur !== el && isUniqueId(cur)) {
        parts.unshift('#' + cssEscapeIdent(cur.id));
        break;
      }
      parts.unshift(segment(cur));
      if (cur === document.body) break;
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

  function fingerprint(el) {
    var rect = el.getBoundingClientRect();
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
    var classes = [];
    if (el.classList && el.classList.length) classes = Array.prototype.slice.call(el.classList);
    else if (el.getAttribute && el.getAttribute('class')) classes = el.getAttribute('class').split(/\s+/).filter(Boolean);
    var ownText = '';
    if (el.childNodes) {
      for (var c = 0; c < el.childNodes.length; c++) {
        if (el.childNodes[c].nodeType === 3) ownText += el.childNodes[c].nodeValue;
      }
    }
    ownText = (ownText || el.textContent || '').trim().slice(0, 120);
    return {
      selector: selectorFor(el),
      tag: /svg/i.test(el.namespaceURI || '') ? el.tagName : el.tagName.toLowerCase(),
      id: el.id || '',
      classes: classes,
      text: ownText,
      attrs: attrs,
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      path: [fullPath(el)],
    };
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
    list: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>',
    play: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M7 4.5v15l13-7.5Z" fill="currentColor" stroke="none"/></svg>',
    refresh: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    close: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    check: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 6 9 17l-5-5"/></svg>',
    cursor: '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 3l7.07 16.97 2.51-7.39 7.39-2.51L3 3z"/><path d="M13 13l7 7"/></svg>',
  };

  var host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText =
    'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
  var shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML =
    '<style>' +
    ':host{font-family:system-ui,"Segoe UI",Roboto,sans-serif}' +
    '@keyframes eqPop{from{opacity:0;transform:scale(.92) translateY(6px)}to{opacity:1;transform:none}}' +
    '@keyframes eqUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}' +
    '@keyframes eqTask{from{opacity:0;transform:translateX(8px)}to{opacity:1;transform:none}}' +
    '@keyframes eqPulse{0%,100%{opacity:1}50%{opacity:.5}}' +
    '@keyframes eqRing{0%{box-shadow:0 0 0 0 rgba(255,196,107,.65)}100%{box-shadow:0 0 0 14px rgba(255,196,107,0)}}' +
    '#panel,#sel{position:fixed;width:330px;max-width:calc(100vw - 24px);max-height:66vh;overflow:auto;pointer-events:auto;background:#211F26;color:#E6E0E9;border:1px solid #39363F;border-radius:14px;padding:14px 16px;font-size:13px;line-height:1.45}' +
    '#panel{right:12px;bottom:76px;animation:eqUp .25s cubic-bezier(.2,0,0,1)}' +
    '#sel{left:12px;top:76px;right:auto;bottom:auto;animation:eqPop .22s cubic-bezier(.34,1.56,.64,1);transition:width .18s ease-out}' +
    '#sel.choice{width:214px}' +
    '#head{display:flex;align-items:center;gap:8px}' +
    '#head strong{font-size:14px;color:#FFC46B}' +
    '#conn{flex:1;font-size:11px;color:#A49DB0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    'button{cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #938F99;background:#2B2930;color:#FFC46B;border-radius:999px;padding:6px 14px;font-size:12px;font-weight:600;transition:background .15s ease-out,transform .12s ease-out}' +
    'button:hover{background:#38343F}' +
    'button:active{transform:scale(.96)}' +
    'button:focus-visible{outline:2px solid #FFC46B;outline-offset:2px}' +
    'button.active{background:#FFC46B;color:#4A2A00;border-color:#FFC46B}' +
    '#eq-act-edit{background:#FFC46B;color:#4A2A00;border-color:#FFC46B;padding:10px 14px;font-size:13px}' +
    '#eq-act-delete{background:#633B48;color:#FFD8E4;border-color:#633B48;padding:10px 14px;font-size:13px}' +
    '#eq-act-delete:hover{background:#7A4A5C}' +
    '#eq-apply{background:#FFC46B;color:#4A2A00;border-color:#FFC46B}' +
    '#cluster{position:fixed;right:12px;bottom:12px;display:flex;align-items:center;gap:10px;pointer-events:none}' +
    '#cluster button{pointer-events:auto}' +
    '#eq-queue-pill{background:#2B2930;color:#E6E0E9;border:1px solid #49454F;padding:9px 16px;font-size:12px}' +
    '#eq-queue-pill:hover{background:#38343F}' +
    '#eq-ballWrap{position:relative;width:48px;height:48px;flex:0 0 auto}' +
    '#eq-ball{width:48px;height:48px;border-radius:50%;background:#FFC46B;color:#4A2A00;border:2px solid #141218;font-size:14px;font-weight:700;padding:0;transition:transform .15s ease-out}' +
    '#eq-ball:hover{transform:scale(1.08)}' +
    '#eq-ball:active{transform:scale(.94)}' +
    '#eq-ball.active{background:#F57C00;color:#1D1B20}' +
    '#eq-badge{position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;border-radius:9px;background:#F2B8B5;color:#601410;font-size:11px;font-weight:700;line-height:18px;text-align:center;padding:0 4px;pointer-events:none;animation:eqPop .25s cubic-bezier(.34,1.56,.64,1)}' +
    '#eq-badge.run{background:#FFC46B;color:#4A2A00;animation:eqPulse 1.2s ease-in-out infinite}' +
    '#eq-queue-pill.running{border-color:#FFC46B;color:#FFC46B;animation:eqPulse 1.2s ease-in-out infinite}' +
    '#eq-ball.running{animation:eqRing 1.2s ease-out infinite}' +
    '#eq-ball.finished{background:#274E2D;color:#CDEBCB;border-color:#CDEBCB}' +
    'textarea{width:100%;box-sizing:border-box;resize:none;margin-top:8px;border:1px solid #938F99;border-radius:10px;padding:9px 11px;font:inherit;background:#1D1B20;color:#E6E0E9;transition:border-color .15s ease-out}' +
    'textarea:focus{outline:2px solid #FFC46B;outline-offset:1px;border-color:#FFC46B}' +
    '#err,#panelErr{background:#5C2B29;border:1px solid #8C4A46;border-radius:10px;padding:8px 10px;margin-top:8px;color:#F9DEDC}' +
    '#actRow{display:flex;gap:8px}' +
    '#actRow button{flex:1;padding:12px 16px}' +
    '#actRow .ic{width:18px;height:18px}' +
    '#actRow[hidden],.acts[hidden]{display:none}' +
    '.task{border-top:1px solid #39363F;padding:9px 0;animation:eqTask .2s ease-out}' +
    '.pill{display:inline-block;font-size:10px;font-weight:700;border-radius:999px;padding:2px 9px;background:#6B4300;color:#FFDEA3}' +
    '.pill.claimed{background:#3F4A5C;color:#D3E3F5;animation:eqPulse 1.2s ease-in-out infinite}.pill.failed{background:#5C2B29;color:#FFDAD6}' +
    '.meta{font-size:11px;color:#A49DB0;word-break:break-all}' +
    '.note{white-space:pre-wrap;word-break:break-word}' +
    '.fail{color:#FFB4AB;font-size:12px;margin-top:2px}' +
    '.acts{margin-top:5px;display:flex;gap:6px}' +
    '#hl{position:fixed;pointer-events:none;border:2px solid #FFC46B;background:rgba(255,196,107,.12);border-radius:4px;z-index:2147483646;transition:top .07s ease-out,left .07s ease-out,width .07s ease-out,height .07s ease-out}' +
    '#tip{position:fixed;pointer-events:none;background:#E6E0E9;color:#322F35;font-size:11px;border-radius:999px;padding:5px 12px;z-index:2147483647;max-width:320px;word-break:break-word}' +
    '.ic{width:16px;height:16px;flex:0 0 auto}' +
    '#eq-ball .ic{width:22px;height:22px}' +
    '#close{padding:6px 9px;margin-left:2px}' +
    '.task:hover{background:#2B2930;border-radius:8px}' +
    '@media (prefers-reduced-motion:reduce){#panel,#sel,.task,#eq-badge,#eq-badge.run,#eq-ball.running,#eq-queue-pill.running{animation:none}button,#eq-ball,#hl,textarea{transition:none}}' +
    '</style>' +
    '<div id="hl" hidden></div><div id="tip" hidden></div>' +
    '<div id="cluster">' +
    '<button id="eq-queue-pill" type="button" title="Queue" aria-expanded="false" aria-controls="panel">' + ICONS.list + '<span id="eq-pill-count">0</span></button>' +
    '<span id="eq-ballWrap"><button id="eq-ball" type="button" title="markit — pick an element" aria-label="markit: pick element" aria-pressed="false">' + ICONS.cursor + '</button><span id="eq-badge" hidden>0</span></span>' +
    '</div>' +
    '<div id="sel" role="dialog" aria-label="Edit or delete element" hidden>' +
    '<div id="actRow"><button id="eq-act-edit" type="button" title="Edit" aria-label="Edit">' + ICONS.edit + '</button><button id="eq-act-delete" type="button" title="Delete" aria-label="Delete">' + ICONS.trash + '</button></div>' +
    '<div id="editBlock" hidden><textarea id="note" rows="3" aria-label="Describe the change" placeholder="Describe the change… (Enter to queue)"></textarea></div>' +
    '<div id="err" role="alert" hidden></div>' +
    '</div>' +
    '<div id="panel" role="dialog" aria-label="Queue" hidden>' +
    '<div id="head"><strong>Queue</strong><span id="conn" aria-live="polite">connecting…</span><button id="eq-apply" type="button" title="Start agent drain" aria-label="Apply queue">' + ICONS.play + '</button><button id="refresh" type="button" title="Refresh" aria-label="Refresh">' + ICONS.refresh + '</button><button id="close" type="button" title="Close queue" aria-label="Close queue">' + ICONS.close + '</button></div>' +
    '<div id="panelErr" role="alert" hidden></div>' +
    '<div id="list"></div>' +
    '</div>';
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
  var editBlockEl = $('#editBlock');
  var actRowEl = $('#actRow');
  var applyEl = $('#eq-apply');

  var pickMode = false;
  var selected = null;
  var selTargetEl = null;
  var submitting = false;
  var prevCursor = '';
  var editingTaskId = null;
  var lastRunN = 0;
  var finishTimer = null;
  var drainStarting = false;
  var loadSeq = 0;
  var pollTimer = null;
  var lastTipEl = null;
  var lastTipText = '';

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
    connEl.style.color = mode === 'run' ? '#FFC46B' : ok ? '#8FD694' : '#FFB4AB';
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
      ballEl.innerHTML = ICONS.cursor;
    }, 2500);
  }

  function setCount(n, runN) {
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
  }

  function stopPick() {
    pickMode = false;
    ballEl.classList.remove('active');
    ballEl.setAttribute('aria-pressed', 'false');
    hl.hidden = true;
    tip.hidden = true;
    lastTipEl = null;
    lastTipText = '';
    if (document.documentElement) document.documentElement.style.cursor = prevCursor || '';
  }

  function startPick() {
    pickMode = true;
    ballEl.classList.add('active');
    ballEl.setAttribute('aria-pressed', 'true');
    queuePill.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
    selEl.hidden = true;
    prevCursor = document.documentElement ? document.documentElement.style.cursor : '';
    if (document.documentElement) document.documentElement.style.cursor = 'crosshair';
  }

  function openPanel() {
    stopPick();
    selEl.hidden = true;
    panel.hidden = false;
    queuePill.setAttribute('aria-expanded', 'true');
    loadQueue();
    $('#close').focus();
  }

  function closePanel() {
    panel.hidden = true;
    queuePill.setAttribute('aria-expanded', 'false');
    if (selected) selEl.hidden = false;
  }

  function inHost(e) {
    if (!e.composedPath) return e.target === host;
    return e.composedPath().indexOf(host) >= 0;
  }

  function onMouseOver(e) {
    if (!pickMode || inHost(e)) return;
    var el = e.target;
    if (!el || el.nodeType !== 1) return;
    var r = el.getBoundingClientRect();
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
    var x = Math.min(e.clientX + 14, window.innerWidth - 330);
    var y = Math.min(e.clientY + 14, window.innerHeight - 60);
    tip.style.left = Math.max(4, x) + 'px';
    tip.style.top = Math.max(4, y) + 'px';
  }

  function onClick(e) {
    if (!pickMode || inHost(e)) return;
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
    if (e.key !== 'Escape') return;
    if (!selEl.hidden) {
      selected = null;
      selTargetEl = null;
      noteEl.value = '';
      selEl.hidden = true;
      showError('');
      startPick();
    } else if (!panel.hidden) {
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

  function positionSel(el) {
    var r = el.getBoundingClientRect();
    var w = selEl.offsetWidth || 330;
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

  function select(el) {
    selected = fingerprint(el);
    selTargetEl = el;
    showChoice();
    stopPick();
    panel.hidden = true;
    selEl.hidden = false;
    positionSel(el);
    showError('');
    actEditEl.focus();
  }

  function renderTasks(tasks) {
    listEl.innerHTML = '';
    if (!tasks.length) {
      var empty = document.createElement('div');
      empty.className = 'meta';
      empty.textContent = 'Queue empty.';
      listEl.appendChild(empty);
      return;
    }
    tasks.forEach(function (t) {
      var wrap = document.createElement('div');
      wrap.className = 'task';
      var html =
        '<div><span class="pill ' + esc(t.status) + '">' + esc(t.status === 'claimed' ? 'processing' : t.status) + '</span> ' +
        '<span class="meta">' + esc(relTime(t.createdAt)) + (t.versionId ? ' · v ' + esc(t.versionId) : '') + ' · ' + esc(t.kind || 'edit') + (t.action === 'delete' ? ' · delete' : '') + '</span></div>' +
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
          deleteTask(t.id, wrap);
        });
        acts.appendChild(editBtn);
        acts.appendChild(delBtn);
        wrap.appendChild(acts);
      }
      listEl.appendChild(wrap);
    });
  }

  function startEdit(wrap, t) {
    if (editingTaskId) return;
    var noteDiv = wrap.querySelector('.note');
    var old = t.note;
    editingTaskId = t.id;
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
      fetch(apiQueue + '/' + encodeURIComponent(t.id), {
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

  function deleteTask(id, wrapEl) {
    fetch(apiQueue + '/' + encodeURIComponent(id), { method: 'DELETE' })
      .then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) throw new Error(d.error || 'delete failed');
          return d;
        });
      })
      .then(function () {
        if (wrapEl) {
          var remaining = listEl.querySelectorAll('.task').length - 1;
          wrapEl.remove();
          if (remaining <= 0) {
            var e = document.createElement('div');
            e.className = 'meta';
            e.textContent = 'Queue empty.';
            listEl.appendChild(e);
          }
          var n = parseInt(pillCountEl.textContent, 10) || 0;
          setCount(Math.max(0, n - 1), lastRunN);
        }
      })
      .catch(function (err) {
        showPanelError('Could not delete task: ' + err.message);
      });
  }

  function loadQueue() {
    if (!projectId) {
      setConn(false, 'missing project id in bookmarklet URL');
      setCount(0);
      return Promise.resolve();
    }
    var mySeq = ++loadSeq;
    return fetch(apiQueue)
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

  applyEl.addEventListener('click', function () {
    if (drainStarting) return;
    drainStarting = true;
    fetch(apiDrain, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-EQ-Drain': 'start' },
      body: '{}',
    })
      .then(function (r) {
        return r.json().then(function (d) {
          return { ok: r.ok, status: r.status, d: d };
        });
      })
      .then(function (res) {
        drainStarting = false;
        if (res.ok) {
          showPanelError('Drain started — agent applying queued tasks; list refreshes automatically.');
          loadQueue();
          return;
        }
        if (res.status === 409 && res.d.prompt) {
          var msg = 'Bridge has no drain command configured.';
          try {
            navigator.clipboard.writeText(res.d.prompt).then(
              function () { showPanelError(msg + ' Prompt copied — paste into your coding agent.'); },
              function () { showPanelError(msg + ' Copy this prompt into your coding agent: ' + res.d.prompt); }
            );
          } catch (e) {
            showPanelError(msg + ' Copy this prompt into your coding agent: ' + res.d.prompt);
          }
          return;
        }
        showPanelError(res.d.error || 'Could not start drain.');
      })
      .catch(function (err) {
        drainStarting = false;
        showPanelError('Could not reach bridge: ' + err.message);
      });
  });
  ballEl.addEventListener('click', function () {
    if (pickMode) {
      stopPick();
      return;
    }
    selected = null;
    noteEl.value = '';
    showError('');
    startPick();
  });
  queuePill.addEventListener('click', function () {
    if (panel.hidden) openPanel();
    else closePanel();
  });
  actEditEl.addEventListener('click', function () {
    showEdit();
  });
  actDelEl.addEventListener('click', function () {
    submitTask(true);
  });
  function submitTask(isDelete) {
    if (!selected || submitting) return;
    var note = isDelete ? 'Delete this element' : noteEl.value.trim();
    if (!isDelete && !note) {
      showError('Write a short note first.');
      noteEl.focus();
      return;
    }
    submitting = true;
    fetch(apiQueue, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        note: note,
        url: location.href,
        versionId: versionId || null,
        kind: 'edit',
        action: isDelete ? 'delete' : 'edit',
        element: selected,
      }),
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
        noteEl.value = '';
        selEl.hidden = true;
        showError('');
        setConn(true, 'bridge connected · ' + bridgeOrigin);
        loadQueue();
      })
      .catch(function (err) {
        submitting = false;
        if (err.fromServer) {
          setConn(false, 'bridge error: ' + err.message);
          showError(err.message + ' Your note and selection are kept.');
        } else {
          setConn(false, 'bridge unreachable: ' + err.message);
          showError(
            'Could not reach bridge: ' + err.message + '. Your note and selection are kept — try again when the bridge is back.'
          );
        }
      });
  }
  noteEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitTask(false);
    }
  });

  function cleanup() {
    document.removeEventListener('mouseover', onMouseOver, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('scroll', onReposition, true);
    window.removeEventListener('resize', onReposition);
    if (pollTimer) clearInterval(pollTimer);
    if (finishTimer) clearTimeout(finishTimer);
    stopPick();
  }
  host.__eqCleanup = cleanup;

  $('#close').addEventListener('click', function () {
    closePanel();
  });

  document.addEventListener('mouseover', onMouseOver, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', onReposition, true);
  window.addEventListener('resize', onReposition);

  loadQueue();
  pollTimer = setInterval(loadQueue, 3000);
})();

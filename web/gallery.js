(function () {
  'use strict';

  var VERSIONS = window.VERSIONS || [];
  var PID = window.PID || '';
  var TOKEN = window.TOKEN || '';
  var frame = document.getElementById('preview-frame');
  var box = document.getElementById('preview-box');
  var stage = document.getElementById('preview-stage');
  var btns = document.querySelectorAll('.ver-btn');
  var sizeSection = document.getElementById('gp-size');
  var sizeBar = document.querySelector('.size-buttons');
  var applyBtn = document.querySelector('.apply-btn');
  var applyMsg = document.querySelector('.apply-msg');
  var panel = document.getElementById('gallery-panel');
  var ball = document.getElementById('gallery-ball');
  var closeBtn = document.getElementById('gp-close');
  var currentId = null;
  var currentSize = null;
  var currentSizes = [];
  var panelTimer = null;
  var resizeTimer = null;
  var reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function reducedMotion() {
    return !!(reduceQuery && reduceQuery.matches);
  }

  function srcFor(id) {
    return (
      '/versions/' +
      encodeURIComponent(id) +
      '/preview?project=' +
      encodeURIComponent(PID) +
      '&token=' +
      encodeURIComponent(TOKEN) +
      '&gallery=1'
    );
  }

  function versionFor(id) {
    for (var i = 0; i < VERSIONS.length; i++) {
      if (VERSIONS[i].id === id) return VERSIONS[i];
    }
    return null;
  }

  function sizeKey(s) {
    return (s.label || '') + '|' + s.width + 'x' + s.height;
  }

  function sizeText(s) {
    return s.label && s.label !== s.width + '×' + s.height
      ? s.label + ' · ' + s.width + '×' + s.height
      : s.width + '×' + s.height;
  }

  function setPanel(open) {
    if (panelTimer) {
      clearTimeout(panelTimer);
      panelTimer = null;
    }
    if (open) {
      panel.hidden = false;
      void panel.offsetWidth;
      panel.classList.add('open');
    } else {
      panel.classList.remove('open');
      if (reducedMotion()) {
        panel.hidden = true;
      } else {
        panelTimer = setTimeout(function () {
          panel.hidden = true;
          panelTimer = null;
        }, 200);
      }
    }
    ball.classList.toggle('active', open);
    ball.setAttribute('aria-expanded', open ? 'true' : 'false');
    ball.title = open ? 'Hide versions and options' : 'Versions and options';
  }

  ball.addEventListener('click', function () {
    setPanel(!panel.classList.contains('open'));
  });
  closeBtn.addEventListener('click', function () {
    setPanel(false);
    ball.focus();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && panel.classList.contains('open')) {
      setPanel(false);
      ball.focus();
    }
  });

  function applySize(size) {
    if (!size) {
      box.classList.remove('sized');
      box.style.width = '100%';
      box.style.height = '100%';
      frame.style.width = '100%';
      frame.style.height = '100%';
      frame.style.transform = '';
    } else {
      box.classList.add('sized');
      var availW = Math.max(1, stage.clientWidth - 32);
      var availH = Math.max(1, stage.clientHeight - 32);
      var scale = Math.min(1, availW / size.width, availH / size.height);
      box.style.width = Math.round(size.width * scale) + 'px';
      box.style.height = Math.round(size.height * scale) + 'px';
      frame.style.width = size.width + 'px';
      frame.style.height = size.height + 'px';
      frame.style.transformOrigin = 'top left';
      frame.style.transform = 'scale(' + scale + ')';
    }
    var key = size ? sizeKey(size) : '';
    var sb = sizeBar.querySelectorAll('.size-btn');
    for (var i = 0; i < sb.length; i++) {
      var on = sb[i].getAttribute('data-key') === key;
      sb[i].classList.toggle('active', on);
      sb[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function addSizeBtn(key, text, title, size) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'size-btn';
    b.setAttribute('data-key', key);
    b.setAttribute('aria-pressed', 'false');
    b.textContent = text;
    if (title) b.title = title;
    b.addEventListener('click', function () {
      applySize(size);
    });
    sizeBar.appendChild(b);
  }

  function renderSizes(v) {
    currentSizes = v && Array.isArray(v.sizes) ? v.sizes : [];
    sizeBar.textContent = '';
    if (!currentSizes.length) {
      sizeBar.hidden = true;
      sizeSection.hidden = true;
      currentSize = null;
      return;
    }
    sizeBar.hidden = false;
    sizeSection.hidden = false;
    var match = null;
    if (currentSize) {
      for (var i = 0; i < currentSizes.length; i++) {
        if (sizeKey(currentSizes[i]) === sizeKey(currentSize)) {
          match = currentSizes[i];
          break;
        }
      }
    }
    currentSize = match;
    addSizeBtn('', 'Full', 'Full width', null);
    for (var j = 0; j < currentSizes.length; j++) {
      addSizeBtn(sizeKey(currentSizes[j]), sizeText(currentSizes[j]), '', currentSizes[j]);
    }
  }

  function showOne(id) {
    currentId = id;
    window.__markitGalleryVersionId = id;
    var v = versionFor(id);
    renderSizes(v);
    if (!reducedMotion()) frame.classList.add('switching');
    frame.src = srcFor(id);
    applySize(currentSize);
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-id') === id;
      btns[i].classList.toggle('active', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  frame.addEventListener('load', function () {
    frame.classList.remove('switching');
  });
  for (var i = 0; i < btns.length; i++) {
    btns[i].addEventListener('click', function () {
      showOne(this.getAttribute('data-id'));
    });
  }
  window.addEventListener('resize', function () {
    if (currentSize) {
      box.classList.add('instant');
      applySize(currentSize);
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        box.classList.remove('instant');
        resizeTimer = null;
      }, 120);
    }
  });
  applyBtn.addEventListener('click', function () {
    if (!currentId) {
      applyMsg.textContent = 'Pick a version first.';
      return;
    }
    var v = versionFor(currentId);
    var label = v ? (v.section ? v.section + ' · ' : '') + v.label : currentId;
    applyBtn.disabled = true;
    applyMsg.textContent = 'Applying…';
    fetch('/api/projects/' + encodeURIComponent(PID) + '/queue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-EQ-Token': TOKEN },
      body: JSON.stringify({
        note: 'Apply version "' + label + '" to the project.',
        kind: 'apply-version',
        versionId: currentId,
        url: location.href,
      }),
    })
      .then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) throw new Error(d.error || 'queue failed');
          return d;
        });
      })
      .then(function () {
        applyMsg.textContent = '';
      })
      .catch(function (e) {
        applyMsg.textContent = 'Could not queue: ' + e.message;
      })
      .then(function () {
        applyBtn.disabled = false;
      });
  });
  function versionsSignature(list) {
    return JSON.stringify(
      (Array.isArray(list) ? list : []).map(function (v) {
        return [v.id, v.label || '', v.section || null, v.sizes || []];
      })
    );
  }

  var versionsSig = versionsSignature(VERSIONS);
  var checkingVersions = false;

  function checkVersions() {
    if (checkingVersions || !PID || !TOKEN || document.hidden) return;
    checkingVersions = true;
    fetch('/api/projects/' + encodeURIComponent(PID) + '/versions', {
      headers: { 'X-EQ-Token': TOKEN },
    })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (list) {
        if (Array.isArray(list) && versionsSignature(list) !== versionsSig) location.reload();
      })
      .catch(function () {})
      .then(function () {
        checkingVersions = false;
      });
  }

  setInterval(checkVersions, 1500);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) checkVersions();
  });

  var galleryEvents = null;
  function connectGalleryEvents() {
    if (typeof EventSource !== 'function' || !PID || !TOKEN) return;
    galleryEvents = new EventSource(
      '/api/projects/' + encodeURIComponent(PID) + '/gallery-events?token=' + encodeURIComponent(TOKEN)
    );
  }
  window.addEventListener('pagehide', function () {
    if (galleryEvents) {
      galleryEvents.close();
      galleryEvents = null;
    }
  });
  window.addEventListener('pageshow', function () {
    if (!galleryEvents) connectGalleryEvents();
  });
  connectGalleryEvents();

  var activeBtn = document.querySelector('.ver-btn.active');
  if (activeBtn) showOne(activeBtn.getAttribute('data-id'));
})();

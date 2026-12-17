#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn } = require('node:child_process');

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function canonicalProjectPath(p) {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

function projectIdFor(p) {
  return crypto.createHash('sha256').update(canonicalProjectPath(p)).digest('hex').slice(0, 16);
}

function findExecutableOnPath(name) {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return '';
}

function defaultDrainCmd() {
  return findExecutableOnPath('opencode')
    ? 'opencode run --auto "Drain the markit queue for this project"'
    : '';
}

function stateRootFor(stateDir) {
  if (stateDir) return path.resolve(stateDir);
  if (process.env.EQ_STATE_DIR) return path.resolve(process.env.EQ_STATE_DIR);
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  return path.join(base, 'markit');
}

function createContext(project, stateDir) {
  const projectPath = canonicalProjectPath(project);
  const projectId = projectIdFor(projectPath);
  const stateDirRoot = stateRootFor(stateDir);
  return {
    projectPath,
    projectId,
    stateDir: stateDirRoot,
    projectDir: path.join(stateDirRoot, projectId),
  };
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function ensureProject(ctx) {
  fs.mkdirSync(path.join(ctx.projectDir, 'versions'), { recursive: true });
  const pj = path.join(ctx.projectDir, 'project.json');
  const want = { id: ctx.projectId, path: ctx.projectPath };
  let existing = null;
  try {
    existing = JSON.parse(fs.readFileSync(pj, 'utf8'));
  } catch {
    existing = null;
  }
  if (!existing || existing.id !== want.id || existing.path !== want.path) {
    writeJsonAtomic(pj, want);
  }
}

function queueFile(ctx) {
  return path.join(ctx.projectDir, 'queue.json');
}

function loadQueue(ctx) {
  ensureProject(ctx);
  const f = queueFile(ctx);
  if (!fs.existsSync(f)) return [];
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!Array.isArray(data)) throw httpError(500, 'queue file corrupt');
  return data;
}

function saveQueue(ctx, tasks) {
  writeJsonAtomic(queueFile(ctx), tasks);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withQueueLock(ctx, fn) {
  const lock = queueFile(ctx) + '.lock';
  fs.mkdirSync(ctx.projectDir, { recursive: true });
  const start = Date.now();
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lock, 'wx');
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let stale = false;
      try {
        stale = Date.now() - fs.statSync(lock).mtimeMs > 5000;
      } catch {}
      if (stale) {
        try {
          fs.unlinkSync(lock);
        } catch {}
        continue;
      }
      if (Date.now() - start > 10000) throw httpError(503, 'queue busy, try again');
      sleepSync(20);
    }
  }
  try {
    fs.writeSync(fd, String(process.pid));
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {}
    try {
      fs.unlinkSync(lock);
    } catch {}
  }
}

function normalizeElement(el) {
  const attrs = {};
  if (el.attrs && typeof el.attrs === 'object' && !Array.isArray(el.attrs)) {
    for (const [k, v] of Object.entries(el.attrs)) {
      if (Object.keys(attrs).length >= 50) break;
      attrs[k] =
        typeof v === 'string' ? v.slice(0, 500) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
    }
  }
  const r = el.rect && typeof el.rect === 'object' ? el.rect : {};
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    selector: typeof el.selector === 'string' ? el.selector.slice(0, 2000) : '',
    tag: typeof el.tag === 'string' ? el.tag.slice(0, 100) : '',
    id: typeof el.id === 'string' ? el.id.slice(0, 200) : '',
    classes: Array.isArray(el.classes)
      ? el.classes.filter((c) => typeof c === 'string').map((c) => c.slice(0, 200)).slice(0, 50)
      : [],
    text: typeof el.text === 'string' ? el.text.slice(0, 500) : '',
    attrs,
    rect: { x: num(r.x), y: num(r.y), width: num(r.width), height: num(r.height) },
    path: Array.isArray(el.path) ? el.path.filter((p) => typeof p === 'string') : [],
  };
}

function newTaskId(tasks) {
  const used = new Set(tasks.map((t) => t.id));
  let id = '';
  do {
    id = crypto.randomBytes(4).toString('hex');
  } while (used.has(id));
  return id;
}

function createTask(ctx, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'task body required');
  }
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (!note) throw httpError(400, 'note required');
  const kind = input.kind === undefined || input.kind === null ? 'edit' : input.kind;
  if (kind !== 'edit' && kind !== 'apply-version') {
    throw httpError(400, 'kind must be edit or apply-version');
  }
  const action = input.action === undefined || input.action === null ? 'edit' : input.action;
  if (action !== 'edit' && action !== 'delete') {
    throw httpError(400, 'action must be edit or delete');
  }
  const versionId = input.versionId ? String(input.versionId) : null;
  if (kind === 'apply-version' && !versionId) {
    throw httpError(400, 'versionId required for apply-version');
  }
  if (input.versionId !== undefined && input.versionId !== null && typeof input.versionId !== 'string') {
    throw httpError(400, 'versionId must be a string');
  }
  if (versionId) {
    try {
      getVersion(ctx, versionId);
    } catch {
      throw httpError(400, 'version not found: ' + versionId);
    }
  }
  const el =
    input.element && typeof input.element === 'object' && !Array.isArray(input.element) ? input.element : {};
  if (kind === 'edit') {
    if (!input.element || typeof input.element !== 'object' || Array.isArray(input.element)) {
      throw httpError(400, 'element required');
    }
    if (typeof el.selector !== 'string' || !el.selector.trim()) {
      throw httpError(400, 'element.selector required');
    }
  }
  return withQueueLock(ctx, () => {
    const tasks = loadQueue(ctx);
    const element = normalizeElement(el);
    const selector = element.selector;
    const dup = tasks.find(
      (t) =>
        (t.status === 'queued' || t.status === 'claimed') &&
        t.kind === kind &&
        t.action === action &&
        t.note === note &&
        (t.versionId || null) === versionId &&
        ((t.element && t.element.selector) || '') === selector
    );
    if (dup) return dup;
    const now = new Date().toISOString();
    const task = {
      id: newTaskId(tasks),
      projectId: ctx.projectId,
      url: typeof input.url === 'string' ? input.url : '',
      versionId,
      kind,
      action,
      note,
      element,
      status: 'queued',
      createdAt: now,
      claimedAt: null,
      updatedAt: now,
      agentNote: '',
    };
    tasks.push(task);
    saveQueue(ctx, tasks);
    return task;
  });
}

function claimQueued(ctx) {
  return withQueueLock(ctx, () => {
    const tasks = loadQueue(ctx);
    const now = new Date().toISOString();
    const claimed = [];
    for (const t of tasks) {
      if (t.status === 'queued') {
        t.status = 'claimed';
        t.claimedAt = now;
        t.updatedAt = now;
        claimed.push(t);
      }
    }
    if (claimed.length) saveQueue(ctx, tasks);
    return claimed;
  });
}

function findTask(tasks, id) {
  const t = tasks.find((x) => x.id === id);
  if (!t) throw httpError(404, 'task not found: ' + id);
  return t;
}

function markDone(ctx, id, note) {
  return withQueueLock(ctx, () => {
    const tasks = loadQueue(ctx);
    const t = findTask(tasks, id);
    if (t.status === 'done' || t.status === 'failed') {
      throw httpError(409, 'task already ' + t.status);
    }
    t.status = 'done';
    t.agentNote = note ? String(note) : '';
    t.updatedAt = new Date().toISOString();
    saveQueue(ctx, tasks);
    return t;
  });
}

function markFailed(ctx, id, reason) {
  const r = typeof reason === 'string' ? reason.trim() : '';
  if (!r) throw httpError(400, 'reason required');
  return withQueueLock(ctx, () => {
    const tasks = loadQueue(ctx);
    const t = findTask(tasks, id);
    if (t.status === 'done' || t.status === 'failed') {
      throw httpError(409, 'task already ' + t.status);
    }
    t.status = 'failed';
    t.agentNote = r;
    t.updatedAt = new Date().toISOString();
    saveQueue(ctx, tasks);
    return t;
  });
}

function resetClaimed(ctx) {
  return withQueueLock(ctx, () => {
    const tasks = loadQueue(ctx);
    const now = new Date().toISOString();
    let n = 0;
    for (const t of tasks) {
      if (t.status === 'claimed') {
        t.status = 'queued';
        t.claimedAt = null;
        t.updatedAt = now;
        n++;
      }
    }
    if (n) saveQueue(ctx, tasks);
    return n;
  });
}

function editTaskNote(ctx, id, note) {
  const n = typeof note === 'string' ? note.trim() : '';
  if (!n) throw httpError(400, 'note required');
  return withQueueLock(ctx, () => {
    const tasks = loadQueue(ctx);
    const t = findTask(tasks, id);
    if (t.status !== 'queued') throw httpError(409, 'only queued tasks can be edited');
    t.note = n;
    t.updatedAt = new Date().toISOString();
    saveQueue(ctx, tasks);
    return t;
  });
}

function deleteTask(ctx, id) {
  return withQueueLock(ctx, () => {
    const tasks = loadQueue(ctx);
    const idx = tasks.findIndex((x) => x.id === id);
    if (idx < 0) throw httpError(404, 'task not found: ' + id);
    if (tasks[idx].status !== 'queued') throw httpError(409, 'only queued tasks can be deleted');
    const [removed] = tasks.splice(idx, 1);
    saveQueue(ctx, tasks);
    return removed;
  });
}

function versionsDir(ctx) {
  return path.join(ctx.projectDir, 'versions');
}

function listVersions(ctx) {
  ensureProject(ctx);
  const dir = versionsDir(ctx);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(dir, entry.name, 'meta.json');
    try {
      out.push(JSON.parse(fs.readFileSync(metaPath, 'utf8')));
    } catch (err) {
      console.error('markit: skipping unreadable version meta ' + metaPath + ': ' + err.message);
    }
  }
  out.sort((a, b) => {
    if (a.createdAt < b.createdAt) return -1;
    if (a.createdAt > b.createdAt) return 1;
    return String(a.id).localeCompare(String(b.id));
  });
  return out;
}

function getVersion(ctx, id) {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw httpError(404, 'version not found: ' + id);
  const dir = path.join(versionsDir(ctx), id);
  const metaPath = path.join(dir, 'meta.json');
  const previewPath = path.join(dir, 'preview.html');
  if (!fs.existsSync(metaPath) || !fs.existsSync(previewPath)) {
    throw httpError(404, 'version not found: ' + id);
  }
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    throw httpError(500, 'version meta corrupt: ' + id);
  }
  return { ...meta, previewPath };
}

function clearVersions(ctx) {
  return withQueueLock(ctx, () => {
    ensureProject(ctx);
    const dir = versionsDir(ctx);
    const entries = fs.readdirSync(dir);
    for (const entry of entries) fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
    return entries.length;
  });
}

function publishVersion(ctx, input) {
  const label = input && typeof input.label === 'string' ? input.label.trim() : '';
  if (!label) throw httpError(400, 'label required');
  if (!input || typeof input.file !== 'string' || !input.file) {
    throw httpError(400, '--file required');
  }
  const src = path.resolve(input.file);
  if (!fs.existsSync(src)) throw httpError(400, 'preview file not found: ' + input.file);
  if (!fs.statSync(src).isFile()) throw httpError(400, 'preview file must be a file: ' + input.file);
  ensureProject(ctx);
  const existing = listVersions(ctx);
  let when = new Date();
  if (existing.length) {
    const last = new Date(existing[existing.length - 1].createdAt).getTime();
    if (Number.isFinite(last) && when.getTime() <= last) when = new Date(last + 1);
  }
  const used = new Set(existing.map((v) => v.id));
  let id = '';
  do {
    id = crypto.randomBytes(6).toString('hex');
  } while (used.has(id));
  const dir = path.join(versionsDir(ctx), id);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(src, path.join(dir, 'preview.html'));
  const section = input && typeof input.section === 'string' ? input.section.trim() : '';
  const meta = {
    id,
    label,
    createdAt: when.toISOString(),
    sourceFilename: path.basename(src),
    note: input.note ? String(input.note) : null,
    section: section || null,
  };
  writeJsonAtomic(path.join(dir, 'meta.json'), meta);
  return meta;
}

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BRAND_FILES = {
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/favicon.ico': ['favicon.ico', 'image/x-icon'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/logo-amber.svg': ['logo-amber.svg', 'image/svg+xml'],
};
const BRAND_HEAD =
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml">' +
  '<link rel="icon" href="/favicon.ico" sizes="any">' +
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png">' +
  '<meta name="theme-color" content="#FFC46B">';
const BRAND_LOGO = '<img class="logo" src="/logo-amber.svg" alt="Markit" width="208" height="64">';

function landingPage(ctx, port) {
  const snippet =
    '<script src="http://127.0.0.1:' +
    port +
    '/inject.js?project=' +
    ctx.projectId +
    '"></script>';
  const versions = listVersions(ctx);
  const versionList = versions.length
    ? '<ul>' +
      versions.map((v) => '<li>' + esc(v.label) + ' <small>(' + esc(v.id) + ', ' + esc(v.createdAt) + ')</small></li>').join('') +
      '</ul>'
    : '<p>No versions published yet.</p>';
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<title>markit bridge</title>' + BRAND_HEAD +
    '<style>body{font-family:system-ui,"Segoe UI",Roboto,sans-serif;margin:2rem;max-width:44rem;background:#141218;color:#E6E0E9}h1,h2{color:#FFC46B}code{background:#2B2930;color:#FFC46B;padding:.1em .3em;border-radius:6px}a{color:#FFC46B}.logo{display:block;width:208px;height:auto;margin-bottom:1.25rem}</style>' +
    '</head><body>' +
    BRAND_LOGO +
    '<h1>markit bridge</h1>' +
    '<p>Project: <code>' + esc(ctx.projectPath) + '</code></p>' +
    '<p>Project id: <code>' + esc(ctx.projectId) + '</code></p>' +
    '<p>Paste this one line into your site HTML before <code>&lt;/body&gt;</code>:</p>' +
    '<p><code>' + esc(snippet) + '</code></p>' +
    '<p><a href="/gallery?project=' + esc(ctx.projectId) + '">Versions gallery</a></p>' +
    '<h2>Published versions</h2>' +
    versionList +
    '<p>When finished queueing, tell your agent to drain the queue.</p>' +
    '</body></html>'
  );
}

function galleryPage(ctx) {
  const versions = listVersions(ctx);
  const VER_ICON =
    '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 2 7l10 5 10-5Z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>';
  const FS_ICON =
    '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M16 21h3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/></svg>';
  const FS_EXIT_ICON =
    '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3"/></svg>';
  const APPLY_ICON =
    '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5M12 15V3"/></svg>';
  const groups = [];
  const groupIndex = new Map();
  versions.forEach((v, i) => {
    const key = v.section || '';
    let group = groupIndex.get(key);
    if (!group) {
      group = { section: v.section || null, items: [] };
      groupIndex.set(key, group);
      groups.push(group);
    }
    group.items.push({ v, i });
  });
  const hasSections = groups.some((g) => g.section);
  const buttonFor = (v, active) =>
    '<button type="button" class="ver-btn' +
    (active ? ' active' : '') +
    '" aria-pressed="' +
    (active ? 'true' : 'false') +
    '" data-id="' +
    esc(v.id) +
    '">' +
    VER_ICON +
    esc(v.label) +
    '</button>';
  const panels = groups
    .map((g, gi) => {
      const heading = g.section || (hasSections ? 'Other' : 'Preview');
      const btns = g.items
        .map(({ v }, i) => buttonFor(v, i === g.items.length - 1))
        .join(' ');
      return (
        '<section class="ver-panel" aria-labelledby="ver-group-' + gi + '">' +
        '<h2 id="ver-group-' + gi + '">' + esc(heading) + '</h2>' +
        '<div class="ver-buttons">' + btns + '</div>' +
        '<div class="ver-controls">' +
        '<button type="button" class="fs-btn" title="Fullscreen preview" aria-label="Fullscreen preview">' +
        '<span class="fs-enter">' + FS_ICON + '</span><span class="fs-exit">' + FS_EXIT_ICON + '</span></button>' +
        '<button type="button" class="apply-btn" title="Apply this version to project" aria-label="Apply this version to project">' + APPLY_ICON + '</button>' +
        '<span class="apply-msg" role="status"></span></div>' +
        '<iframe class="preview-frame" title="' + esc(heading) + ' preview" allowfullscreen></iframe>' +
        '</section>'
      );
    })
    .join('');
  const emptyMsg = versions.length ? '' : '<p>No versions published yet. Run <code>eq publish</code> to add one.</p>';
  const data = JSON.stringify(versions.map((v) => ({ id: v.id, label: v.label, section: v.section || null }))).replace(/</g, '\\u003c');
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<title>markit gallery</title>' + BRAND_HEAD +
    '<style>@keyframes gUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}body{font-family:system-ui,"Segoe UI",Roboto,sans-serif;margin:0;padding:2rem;background:#141218;color:#E6E0E9;min-height:100vh}.logo{display:block;width:208px;height:auto;margin-bottom:1rem}h1{color:#FFC46B;margin-top:0}h2{color:#FFC46B;font-size:1.05rem}.ver-panel{background:#211F26;border:1px solid #39363F;border-radius:14px;padding:16px 20px 20px;margin:18px 0;animation:gUp .35s ease-out both}.preview-frame{width:100%;height:65vh;border:1px solid #39363F;border-radius:10px;background:#fff}a{color:#FFC46B}.ver-buttons{margin:0 0 .35rem}.ver-btn{margin:0 .35rem .6rem 0;padding:.6rem 1.15rem;cursor:pointer;border-radius:999px;border:1px solid #938F99;background:#2B2930;color:#FFC46B;font:inherit;font-weight:600;transition:background .15s ease-out,color .15s ease-out,transform .12s ease-out}.ver-btn:hover{background:#38343F}.ver-btn:active{transform:scale(.95)}.ver-btn:focus-visible{outline:2px solid #FFC46B;outline-offset:2px}.ver-btn.active{background:#FFC46B;color:#4A2A00;border-color:#FFC46B}.ver-btn .ic{width:16px;height:16px;vertical-align:-3px;margin-right:3px}.fs-btn{margin:0 .35rem .6rem 0;padding:.6rem .8rem;cursor:pointer;border-radius:999px;border:1px solid #938F99;background:#2B2930;color:#FFC46B;transition:background .15s ease-out,transform .12s ease-out}.fs-btn:hover{background:#38343F}.fs-btn:active{transform:scale(.95)}.fs-btn:focus-visible{outline:2px solid #FFC46B;outline-offset:2px}.fs-btn .ic{width:16px;height:16px;vertical-align:-3px}.fs-btn .fs-exit{display:none}.fs-btn.exit .fs-enter{display:none}.fs-btn.exit .fs-exit{display:inline}.preview-frame:fullscreen{width:100%;height:100%;border:none;border-radius:0}.apply-btn{margin:0 .35rem .6rem 0;padding:.6rem .8rem;cursor:pointer;border-radius:999px;border:1px solid #FFC46B;background:#FFC46B;color:#4A2A00;transition:background .15s ease-out,transform .12s ease-out}.apply-btn:hover{background:#FFD08A}.apply-btn:active{transform:scale(.95)}.apply-btn:disabled{opacity:.55;cursor:wait}.apply-btn:focus-visible{outline:2px solid #FFC46B;outline-offset:2px}.apply-btn .ic{width:16px;height:16px;vertical-align:-3px}.apply-msg{color:#A49DB0;font-size:12px;margin-left:6px}@media (prefers-reduced-motion:reduce){.ver-panel{animation:none}.ver-btn,.fs-btn,.apply-btn{transition:none}}</style>' +
    '</head><body>' +
    BRAND_LOGO +
    '<h1>Versions gallery</h1>' +
    '<p>Project: <code>' + esc(ctx.projectPath) + '</code> · <a href="/">bridge landing</a></p>' +
    emptyMsg +
    panels +
    '<script>var VERSIONS=' + data + ';' +
    'var PID=' + JSON.stringify(ctx.projectId) + ';' +
    'function srcFor(id){return "/versions/"+encodeURIComponent(id)+"/preview?project="+encodeURIComponent(PID);}' +
    'function versionFor(id){for(var i=0;i<VERSIONS.length;i++){if(VERSIONS[i].id===id)return VERSIONS[i];}return null;}' +
    'var panels=document.querySelectorAll(".ver-panel");' +
    'for(var p=0;p<panels.length;p++){(function(panel){' +
    'var frame=panel.querySelector(".preview-frame");' +
    'var btns=panel.querySelectorAll(".ver-btn");' +
    'var fsBtn=panel.querySelector(".fs-btn");' +
    'var applyBtn=panel.querySelector(".apply-btn");' +
    'var applyMsg=panel.querySelector(".apply-msg");' +
    'var currentId=null;' +
    'function showOne(id){currentId=id;frame.src=srcFor(id);for(var i=0;i<btns.length;i++){var on=btns[i].getAttribute("data-id")===id;btns[i].classList.toggle("active",on);btns[i].setAttribute("aria-pressed",on?"true":"false");}}' +
    'for(var i=0;i<btns.length;i++)btns[i].addEventListener("click",function(){showOne(this.getAttribute("data-id"));});' +
    'fsBtn.addEventListener("click",function(){if(document.fullscreenElement){document.exitFullscreen();return;}if(frame.requestFullscreen){var pr=frame.requestFullscreen();if(pr&&pr.catch)pr.catch(function(){if(currentId)window.open(srcFor(currentId),"_blank");});}else if(currentId){window.open(srcFor(currentId),"_blank");}});' +
    'document.addEventListener("fullscreenchange",function(){var on=document.fullscreenElement===frame;fsBtn.classList.toggle("exit",on);fsBtn.title=on?"Exit fullscreen":"Fullscreen preview";fsBtn.setAttribute("aria-label",on?"Exit fullscreen":"Fullscreen preview");});' +
    'applyBtn.addEventListener("click",function(){' +
    'if(!currentId){applyMsg.textContent="Pick a version first.";return;}' +
    'var v=versionFor(currentId);var label=v?(v.section?v.section+" · ":"")+v.label:currentId;' +
    'applyBtn.disabled=true;applyMsg.textContent="Queuing apply…";' +
    'fetch("/api/projects/"+encodeURIComponent(PID)+"/queue",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({note:"Apply version \\""+label+"\\" to the project.",kind:"apply-version",versionId:currentId,url:location.href})})' +
    '.then(function(r){return r.json().then(function(d){if(!r.ok)throw new Error(d.error||"queue failed");return d;});})' +
    '.then(function(){applyMsg.textContent="";})' +
    '.catch(function(e){applyMsg.textContent="Could not queue: "+e.message;})' +
    '.then(function(){applyBtn.disabled=false;});});' +
    'if(btns.length)showOne(btns[btns.length-1].getAttribute("data-id"));' +
    '})(panels[p]);}' +
    '</script>' +
    '</body></html>'
  );
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-EQ-Drain');
}

function sendJson(res, status, data) {
  setCors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendText(res, status, text, type) {
  setCors(res);
  res.writeHead(status, { 'Content-Type': type || 'text/plain; charset=utf-8' });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1000000) {
        reject(httpError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(httpError(400, 'invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function createBridge(opts) {
  if (!opts || typeof opts !== 'object') throw new Error('createBridge requires an options object');
  const ctx = opts.projectId ? opts : createContext(opts.project || opts.projectPath, opts.stateDir);
  if (!ctx.projectPath || !ctx.projectDir || !ctx.projectId) throw new Error('createBridge: incomplete project context');
  const overlayPath = path.join(__dirname, 'overlay.js');
  let configuredOrigin = '';
  let configuredDrainCmd = '';
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(ctx.projectDir, 'project.json'), 'utf8'));
    if (typeof meta.origin === 'string') configuredOrigin = meta.origin;
    if (typeof meta.drainCmd === 'string') configuredDrainCmd = meta.drainCmd;
  } catch {}
  const drainCmd =
    opts && typeof opts.drainCmd === 'string'
      ? opts.drainCmd
      : typeof process.env.EQ_DRAIN_CMD === 'string'
        ? process.env.EQ_DRAIN_CMD
        : configuredDrainCmd || defaultDrainCmd();
  let drainRunning = false;
  let server;
  const currentPort = () => {
    try {
      const a = server.address();
      if (a && a.port) return a.port;
    } catch {
    }
    return (opts && opts.port) || 7331;
  };

  function dec(s) {
    try {
      return decodeURIComponent(s);
    } catch {
      throw httpError(400, 'bad URL encoding');
    }
  }

  async function handle(req, res) {
    const u = new URL(req.url, 'http://127.0.0.1');
    const pathname = u.pathname;
    const method = req.method || 'GET';

    const origin = req.headers.origin;
    if (
      origin &&
      !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin) &&
      origin !== configuredOrigin
    ) {
      throw httpError(403, 'origin not allowed');
    }

    if (method === 'OPTIONS') {
      setCors(res);
      res.writeHead(204);
      res.end();
      return;
    }

    const queueMatch = pathname.match(/^\/api\/projects\/([^/]+)\/queue(?:\/([^/]+))?\/?$/);
    if (queueMatch) {
      const pid = dec(queueMatch[1]);
      if (pid !== ctx.projectId) throw httpError(404, 'project not found');
      const taskId = queueMatch[2] ? dec(queueMatch[2]) : null;
      if (method === 'GET' && !taskId) {
        sendJson(res, 200, loadQueue(ctx));
        return;
      }
      if (method === 'POST' && !taskId) {
        const body = await readBody(req);
        sendJson(res, 201, createTask(ctx, body));
        return;
      }
      if (method === 'PATCH' && taskId) {
        const body = await readBody(req);
        sendJson(res, 200, editTaskNote(ctx, taskId, body.note));
        return;
      }
      if (method === 'DELETE' && taskId) {
        const removed = deleteTask(ctx, taskId);
        sendJson(res, 200, { deleted: taskId, task: removed });
        return;
      }
      throw httpError(405, 'method not allowed');
    }

    const versionsApiMatch = pathname.match(/^\/api\/projects\/([^/]+)\/versions\/?$/);
    if (versionsApiMatch) {
      const pid = dec(versionsApiMatch[1]);
      if (pid !== ctx.projectId) throw httpError(404, 'project not found');
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      sendJson(res, 200, listVersions(ctx));
      return;
    }

    const drainMatch = pathname.match(/^\/api\/projects\/([^/]+)\/drain\/?$/);
    if (drainMatch) {
      const pid = dec(drainMatch[1]);
      if (pid !== ctx.projectId) throw httpError(404, 'project not found');
      if (method !== 'POST') throw httpError(405, 'method not allowed');
      if (req.headers['x-eq-drain'] !== 'start') throw httpError(403, 'missing X-EQ-Drain header');
      if (!drainCmd) {
        sendJson(res, 409, {
          error: 'No drain command configured (install opencode or set EQ_DRAIN_CMD)',
          prompt: 'Drain the markit queue for this project',
        });
        return;
      }
      if (drainRunning) {
        sendJson(res, 409, { error: 'Drain already running' });
        return;
      }
      drainRunning = true;
      let child;
      try {
        child = spawn(drainCmd, {
          shell: true,
          cwd: ctx.projectPath,
          env: {
            ...process.env,
            EQ_CLI: path.join(__dirname, 'eq.js'),
            EQ_PROJECT: ctx.projectPath,
            EQ_PROJECT_ID: ctx.projectId,
            EQ_STATE_DIR: ctx.stateDir,
          },
        });
      } catch (err) {
        drainRunning = false;
        throw httpError(500, 'could not start drain: ' + err.message);
      }
      child.stdout.pipe(process.stdout);
      child.stderr.pipe(process.stderr);
      if (child.stdout) child.stdout.on('error', function () {});
      if (child.stderr) child.stderr.on('error', function () {});
      child.on('error', (err) => {
        console.error('markit drain failed to start: ' + err.message);
        drainRunning = false;
      });
      child.on('close', (code) => {
        console.log('markit drain exited with code ' + code);
        drainRunning = false;
      });
      const queued = loadQueue(ctx).filter((t) => t.status === 'queued').length;
      sendJson(res, 202, { started: true, queued });
      return;
    }

    const previewMatch = pathname.match(/^\/versions\/([^/]+)\/preview\/?$/);
    if (previewMatch) {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      if (u.searchParams.get('project') !== ctx.projectId) throw httpError(404, 'project not found');
      const versionId = dec(previewMatch[1]);
      const version = getVersion(ctx, versionId);
      let html = fs.readFileSync(version.previewPath, 'utf8');
      if (u.searchParams.get('raw') !== '1') {
        const tag =
          '<script src="/inject.js?project=' + ctx.projectId + '&version=' + encodeURIComponent(versionId) + '"></script>';
        if (/<\/body\s*>/i.test(html)) {
          html = html.replace(/<\/body\s*>/i, tag + '</body>');
        } else {
          html += tag;
        }
      }
      sendText(res, 200, html, 'text/html; charset=utf-8');
      return;
    }

    if (pathname === '/gallery') {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      const pid = u.searchParams.get('project');
      if (pid !== ctx.projectId) throw httpError(404, 'project not found');
      sendText(res, 200, galleryPage(ctx), 'text/html; charset=utf-8');
      return;
    }

    if (pathname === '/inject.js') {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      const pid = u.searchParams.get('project');
      if (pid !== ctx.projectId) throw httpError(404, 'project not found');
      let js;
      try {
        js = fs.readFileSync(overlayPath, 'utf8');
      } catch {
        throw httpError(500, 'overlay.js not found next to eq.js');
      }
      sendText(res, 200, js, 'text/javascript; charset=utf-8');
      return;
    }

    const brandFile = BRAND_FILES[pathname];
    if (brandFile) {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      let data;
      try {
        data = fs.readFileSync(path.join(__dirname, 'brand', brandFile[0]));
      } catch {
        throw httpError(404, 'not found');
      }
      setCors(res);
      res.writeHead(200, { 'Content-Type': brandFile[1] });
      res.end(data);
      return;
    }

    if (pathname === '/' ) {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      sendText(res, 200, landingPage(ctx, currentPort()), 'text/html; charset=utf-8');
      return;
    }

    throw httpError(404, 'not found');
  }

  server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err.status || 500;
      if (status >= 500) console.error(err.stack || err.message);
      if (res.writableEnded || res.destroyed) return;
      let pathname = req.url || '';
      try {
        pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      } catch {
      }
      const msg = status >= 500 ? 'internal error' : err.message;
      if (pathname.startsWith('/api/')) {
        sendJson(res, status, { error: msg });
      } else {
        sendText(res, status, msg);
      }
    });
  });
  return server;
}

const VALUED_FLAGS = new Set(['project', 'state-dir', 'port', 'file', 'label', 'note', 'reason', 'origin', 'drain-cmd', 'section']);

function parseArgs(argv) {
  const out = { command: null, positionals: [], opts: {} };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const body = tok.slice(2);
      const eqIdx = body.indexOf('=');
      if (eqIdx >= 0) {
        out.opts[body.slice(0, eqIdx)] = body.slice(eqIdx + 1);
      } else if (VALUED_FLAGS.has(body) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        out.opts[body] = argv[i + 1];
        i++;
      } else {
        out.opts[body] = true;
      }
    } else if (!out.command) {
      out.command = tok;
    } else {
      out.positionals.push(tok);
    }
  }
  return out;
}

function cleanLine(s) {
  return String(s === null || s === undefined ? '' : s).replace(/[\u001b\u0000-\u001f]/g, ' ').split('```').join('~~~');
}

function printUsage() {
  console.log([
    'Usage: eq <command> --project <path> [--state-dir <dir>]',
    'Commands:',
    '  init --project <path> [--origin http://localhost:5173] [--drain-cmd "..."] [--port 7331]',
    '  serve --project <path> [--port 7331]',
    '  status --project <path>',
    '  list --project <path>',
    '  drain --project <path>',
    '  done <taskId> --project <path> [--note "..."]',
    '  fail <taskId> --project <path> --reason "..."',
    '  reset --project <path>',
    '  publish --project <path> --file <html> --label "..." [--section "..."] [--note "..."]',
    '  versions --project <path> [--clear]',
  ].join('\n'));
}

function runCli(argv) {
  const { command, positionals, opts } = parseArgs(argv);
  if (!command || command === 'help' || opts.help) {
    printUsage();
    return command ? 0 : 1;
  }
  const stateDir = typeof opts['state-dir'] === 'string' ? opts['state-dir'] : undefined;
  const requireCtx = () => {
    if (typeof opts.project !== 'string' || !opts.project) {
      throw new Error('--project <path> required');
    }
    return createContext(opts.project, stateDir);
  };

  switch (command) {
    case 'init': {
      const ctx = requireCtx();
      loadQueue(ctx);
      const pj = path.join(ctx.projectDir, 'project.json');
      const meta = JSON.parse(fs.readFileSync(pj, 'utf8'));
      let changed = false;
      if (typeof opts.origin === 'string' && opts.origin) {
        let origin;
        try {
          origin = new URL(opts.origin).origin;
        } catch {
          throw new Error('--origin must be a valid URL, e.g. http://localhost:5173');
        }
        if (!origin.startsWith('http://') && !origin.startsWith('https://')) {
          throw new Error('--origin must be an http(s) URL');
        }
        meta.origin = origin;
        changed = true;
      }
      if (opts['drain-cmd'] !== undefined) {
        if (typeof opts['drain-cmd'] !== 'string' || !opts['drain-cmd'].trim()) {
          throw new Error('--drain-cmd must be a non-empty shell command');
        }
        meta.drainCmd = opts['drain-cmd'].trim();
        changed = true;
      }
      if (changed) writeJsonAtomic(pj, meta);
      const port = typeof opts.port === 'string' ? opts.port : '7331';
      console.log('markit initialized for ' + ctx.projectPath + ' (' + ctx.projectId + ')');
      console.log('state: ' + ctx.projectDir + ' (outside your project; nothing written to the project)');
      if (meta.origin) console.log('origin: ' + meta.origin);
      if (meta.drainCmd) console.log('drain: ' + meta.drainCmd);
      console.log(
        'serve: node ' +
          __filename +
          ' serve --project ' +
          ctx.projectPath +
          (stateDir ? ' --state-dir ' + ctx.stateDir : '') +
          ' --port ' +
          port
      );
      console.log(
        'snippet: <script src="http://127.0.0.1:' +
          port +
          '/inject.js?project=' +
          ctx.projectId +
          '"></script>'
      );
      return 0;
    }
    case 'serve': {
      const ctx = requireCtx();
      const port = Number.parseInt(typeof opts.port === 'string' ? opts.port : '7331', 10);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('--port must be an integer between 1 and 65535');
      }
      const server = createBridge({ ...ctx, port });
      server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
          console.error('Port ' + port + ' already in use. Stop the other bridge or pass --port <other>.');
        } else {
          console.error(err.message);
        }
        process.exit(1);
      });
      server.listen(port, '127.0.0.1', () => {
        const p = server.address().port;
        console.log('markit bridge listening on http://127.0.0.1:' + p + '/');
        console.log('Project: ' + ctx.projectPath + ' (' + ctx.projectId + ')');
        console.log('Gallery: http://127.0.0.1:' + p + '/gallery?project=' + ctx.projectId);
      });
      return server;
    }
    case 'status': {
      const ctx = requireCtx();
      const tasks = loadQueue(ctx);
      const counts = { queued: 0, claimed: 0, done: 0, failed: 0 };
      for (const t of tasks) if (counts[t.status] !== undefined) counts[t.status]++;
      console.log('queued: ' + counts.queued);
      console.log('claimed: ' + counts.claimed);
      console.log('done: ' + counts.done);
      console.log('failed: ' + counts.failed);
      return 0;
    }
    case 'list': {
      const ctx = requireCtx();
      const tasks = loadQueue(ctx);
      if (!tasks.length) {
        console.log('No tasks.');
        return 0;
      }
      for (const t of tasks) {
        console.log(
          t.id + ' ' + t.status + ' ' + t.kind + ' ' + t.createdAt + ' ' + ((t.element && t.element.selector) || '') + ' ' + t.note
        );
      }
      return 0;
    }
    case 'drain': {
      const ctx = requireCtx();
      const claimed = claimQueued(ctx);
      if (!claimed.length) {
        console.log('No queued tasks to claim.');
        return 0;
      }
      claimed.forEach((t, i) => {
        console.log('## ' + (i + 1) + '. ' + t.id + ' [' + t.kind + (t.action === 'delete' ? ' delete' : '') + '] ' + cleanLine(t.note));
        console.log('URL: ' + cleanLine(t.url || '-'));
        if (t.versionId) console.log('Version: ' + t.versionId);
        console.log('Selector: ' + cleanLine((t.element && t.element.selector) || ''));
        console.log('Fingerprint:');
        console.log('```json');
        console.log(JSON.stringify(t.element, null, 2));
        console.log('```');
        console.log('');
      });
      return 0;
    }
    case 'done': {
      const ctx = requireCtx();
      const id = positionals[0];
      if (!id) throw new Error('task id required');
      markDone(ctx, id, typeof opts.note === 'string' ? opts.note : '');
      console.log('Done ' + id);
      return 0;
    }
    case 'fail': {
      const ctx = requireCtx();
      const id = positionals[0];
      if (!id) throw new Error('task id required');
      if (typeof opts.reason !== 'string' || !opts.reason.trim()) {
        throw new Error('--reason "..." required');
      }
      markFailed(ctx, id, opts.reason);
      console.log('Failed ' + id);
      return 0;
    }
    case 'reset': {
      const ctx = requireCtx();
      const n = resetClaimed(ctx);
      console.log('Returned ' + n + ' claimed task(s) to queued.');
      return 0;
    }
    case 'publish': {
      const ctx = requireCtx();
      const meta = publishVersion(ctx, {
        file: opts.file,
        label: opts.label,
        section: typeof opts.section === 'string' ? opts.section : undefined,
        note: typeof opts.note === 'string' ? opts.note : undefined,
      });
      console.log(meta.id);
      return 0;
    }
    case 'versions': {
      const ctx = requireCtx();
      if (opts.clear === true) {
        const n = clearVersions(ctx);
        console.log('Cleared ' + n + ' version' + (n === 1 ? '' : 's') + '.');
        return 0;
      }
      const versions = listVersions(ctx);
      if (!versions.length) {
        console.log('No versions published.');
        return 0;
      }
      for (const v of versions) {
        console.log(v.id + ' ' + v.createdAt + ' ' + (v.section ? '[' + v.section + '] ' : '') + v.label);
      }
      return 0;
    }
    default:
      throw new Error('unknown command: ' + command);
  }
}

if (require.main === module) {
  try {
    const code = runCli(process.argv.slice(2));
    if (typeof code === 'number' && code !== 0) process.exit(code);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = {
  projectIdFor,
  createContext,
  createBridge,
  loadQueue,
  createTask,
  claimQueued,
  markDone,
  markFailed,
  resetClaimed,
  editTaskNote,
  deleteTask,
  publishVersion,
  clearVersions,
  listVersions,
};

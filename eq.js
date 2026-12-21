#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn } = require('node:child_process');
const layout = require('./web/layout');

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

function readProjectMeta(file) {
  try {
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) return meta;
  } catch {}
  return null;
}

function tokenEquals(expected, supplied) {
  if (typeof expected !== 'string' || typeof supplied !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function ensureProject(ctx) {
  fs.mkdirSync(path.join(ctx.projectDir, 'versions'), { recursive: true });
  const pj = path.join(ctx.projectDir, 'project.json');
  const existing = readProjectMeta(pj);
  let meta;
  let changed = false;
  if (!existing || existing.id !== ctx.projectId || existing.path !== ctx.projectPath) {
    meta = existing ? { ...existing } : {};
    meta.id = ctx.projectId;
    meta.path = ctx.projectPath;
    changed = true;
  } else {
    meta = { ...existing };
  }
  if (typeof meta.token !== 'string' || !meta.token) {
    meta.token = crypto.randomBytes(16).toString('hex');
    changed = true;
  }
  if (changed) writeJsonAtomic(pj, meta);
  const stored = readProjectMeta(pj);
  if (stored && stored.id === meta.id && stored.path === meta.path && typeof stored.token === 'string' && stored.token) {
    return stored;
  }
  return meta;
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

const SELF_LAYOUT_FIELDS = [
  'display',
  'position',
  'float',
  'margin',
  'flex',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'gridRow',
  'gridColumn',
  'gridArea',
  'alignSelf',
  'justifySelf',
  'order',
  'width',
  'height',
];
const PARENT_LAYOUT_FIELDS = [
  'selector',
  'tag',
  'display',
  'flexDirection',
  'flexWrap',
  'gridTemplateColumns',
  'gridTemplateRows',
  'gap',
  'alignItems',
  'justifyContent',
  'position',
];

function normalizeLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  if (raw.self && typeof raw.self === 'object' && !Array.isArray(raw.self)) {
    const self = {};
    for (const key of SELF_LAYOUT_FIELDS) {
      if (typeof raw.self[key] === 'string') self[key] = raw.self[key].slice(0, 300);
    }
    if (Object.keys(self).length) out.self = self;
  }
  if (raw.parent === null) {
    out.parent = null;
  } else if (raw.parent && typeof raw.parent === 'object' && !Array.isArray(raw.parent)) {
    const parent = {};
    for (const key of PARENT_LAYOUT_FIELDS) {
      if (typeof raw.parent[key] === 'string') parent[key] = raw.parent[key].slice(0, 500);
    }
    if (Array.isArray(raw.parent.classes)) {
      parent.classes = raw.parent.classes
        .filter((c) => typeof c === 'string')
        .map((c) => c.slice(0, 200))
        .slice(0, 50);
    }
    if (
      typeof raw.parent.childCount === 'number' &&
      Number.isInteger(raw.parent.childCount) &&
      raw.parent.childCount >= 0
    ) {
      parent.childCount = raw.parent.childCount;
    }
    if (Object.keys(parent).length) out.parent = parent;
  }
  if (raw.siblings && typeof raw.siblings === 'object' && !Array.isArray(raw.siblings)) {
    const siblings = {};
    if (
      typeof raw.siblings.count === 'number' &&
      Number.isInteger(raw.siblings.count) &&
      raw.siblings.count >= 0
    ) {
      siblings.count = raw.siblings.count;
    }
    if (typeof raw.siblings.onlyChild === 'boolean') siblings.onlyChild = raw.siblings.onlyChild;
    if (Object.keys(siblings).length) out.siblings = siblings;
  }
  return Object.keys(out).length ? out : null;
}

function normalizeMatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const tag = typeof raw.tag === 'string' ? raw.tag.slice(0, 100) : '';
  const classes = Array.isArray(raw.classes)
    ? raw.classes.filter((c) => typeof c === 'string').map((c) => c.slice(0, 200)).slice(0, 50)
    : [];
  const count =
    typeof raw.count === 'number' && Number.isFinite(raw.count) && raw.count >= 0 ? Math.floor(raw.count) : 0;
  return { tag, classes, count };
}

const VISUAL_STYLE_KEYS = [
  'display',
  'background',
  'border',
  'outline',
  'borderRadius',
  'boxShadow',
  'filter',
  'backdropFilter',
  'opacity',
  'overflow',
];

function normalizeVisualStyle(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const key of VISUAL_STYLE_KEYS) {
    if (typeof value[key] === 'string' && value[key]) out[key] = value[key].slice(0, 600);
  }
  return out;
}

function normalizeVisualPseudo(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const key of ['::before', '::after']) {
    const style = normalizeVisualStyle(value[key]);
    if (Object.keys(style).length) out[key] = style;
  }
  return out;
}

function normalizeVisual(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const visual = { style: normalizeVisualStyle(value.style) };
  const pseudo = normalizeVisualPseudo(value.pseudo);
  if (Object.keys(pseudo).length) visual.pseudo = pseudo;
  if (Array.isArray(value.descendants)) {
    const descendants = [];
    for (const item of value.descendants) {
      if (descendants.length >= 30) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const style = normalizeVisualStyle(item.style);
      const childPseudo = normalizeVisualPseudo(item.pseudo);
      if (!Object.keys(style).length && !Object.keys(childPseudo).length) continue;
      const entry = {
        selector: typeof item.selector === 'string' ? item.selector.slice(0, 2000) : '',
        tag: typeof item.tag === 'string' ? item.tag.slice(0, 100) : '',
        id: typeof item.id === 'string' ? item.id.slice(0, 200) : '',
        classes: Array.isArray(item.classes)
          ? item.classes.filter((c) => typeof c === 'string').map((c) => c.slice(0, 200)).slice(0, 50)
          : [],
        style,
      };
      if (Object.keys(childPseudo).length) entry.pseudo = childPseudo;
      descendants.push(entry);
    }
    if (descendants.length) visual.descendants = descendants;
  }
  return visual;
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
  const normalized = {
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
  const layout = normalizeLayout(el.layout);
  if (layout) normalized.layout = layout;
  const visual = normalizeVisual(el.visual);
  if (visual) normalized.visual = visual;
  return normalized;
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
  if (
    action !== 'edit' &&
    action !== 'delete' &&
    action !== 'delete-all' &&
    action !== 'text' &&
    action !== 'duplicate'
  ) {
    throw httpError(400, 'action must be edit, delete, delete-all, text, or duplicate');
  }
  let value = null;
  if (action === 'text') {
    if (typeof input.value !== 'string') throw httpError(400, 'value required for text action');
    if (input.value.length > 5000) throw httpError(400, 'value must be at most 5000 characters');
    value = input.value;
  }
  if (action === 'delete-all') {
    const rawMatch = input.match;
    if (!rawMatch || typeof rawMatch !== 'object' || Array.isArray(rawMatch)) {
      throw httpError(400, 'match required for delete-all action');
    }
    if (typeof rawMatch.tag !== 'string' || !rawMatch.tag.trim()) {
      throw httpError(400, 'match.tag required for delete-all action');
    }
    if (!Array.isArray(rawMatch.classes)) {
      throw httpError(400, 'match.classes must be an array for delete-all action');
    }
  }
  const match = normalizeMatch(input.match);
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
        (t.value ?? null) === value &&
        (t.versionId || null) === versionId &&
        ((t.element && t.element.selector) || '') === selector &&
        (action !== 'delete-all' || JSON.stringify(t.match || null) === JSON.stringify(match))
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
      value,
      element,
      status: 'queued',
      createdAt: now,
      claimedAt: null,
      updatedAt: now,
      agentNote: '',
    };
    if (match) task.match = match;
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

function parseSizeSpec(spec) {
  if (spec && typeof spec === 'object') {
    const label = typeof spec.label === 'string' ? spec.label.trim() : '';
    const width = Number(spec.width);
    const height = Number(spec.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || width > 10000 || height < 1 || height > 10000) {
      throw httpError(400, 'size width and height must be integers between 1 and 10000');
    }
    return { label: label || width + '×' + height, width, height };
  }
  const text = String(spec === null || spec === undefined ? '' : spec).trim();
  const m = text.match(/^(?:(.*?)\s*[=:]\s*)?(\d+)\s*[x×]\s*(\d+)$/i);
  if (!m) throw httpError(400, '--size must look like "Label=390x844" or "390x844": ' + text);
  const label = (m[1] || '').trim();
  const width = Number(m[2]);
  const height = Number(m[3]);
  if (width < 1 || width > 10000 || height < 1 || height > 10000) {
    throw httpError(400, 'size width and height must be between 1 and 10000: ' + text);
  }
  return { label: label || width + '×' + height, width, height };
}

function normalizeSizes(raw) {
  if (raw === true) throw httpError(400, '--size requires a value like "Label=390x844"');
  if (raw === undefined || raw === null || raw === '') return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const size = parseSizeSpec(item);
    const key = size.label + '\u0000' + size.width + '\u0000' + size.height;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(size);
  }
  return out;
}

function publishVersion(ctx, input) {
  const label = input && typeof input.label === 'string' ? input.label.trim() : '';
  if (!label) throw httpError(400, 'label required');
  const sizes = normalizeSizes(input && input.sizes);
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
    sizes,
  };
  writeJsonAtomic(path.join(dir, 'meta.json'), meta);
  return meta;
}

const BRAND_FILES = {
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/favicon.ico': ['favicon.ico', 'image/x-icon'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  '/logo-amber.svg': ['logo-amber.svg', 'image/svg+xml'],
};

function landingPage(ctx, port, token) {
  return layout.renderLanding({
    projectPath: ctx.projectPath,
    projectId: ctx.projectId,
    port,
    versions: listVersions(ctx),
    token,
  });
}

function galleryPage(ctx, token) {
  return layout.renderGallery({
    projectPath: ctx.projectPath,
    projectId: ctx.projectId,
    versions: listVersions(ctx),
    token,
  });
}

function indexPage(entryList, port) {
  return layout.renderIndex({
    port,
    projects: entryList.map((entry) => ({
      projectPath: entry.ctx.projectPath,
      projectId: entry.ctx.projectId,
      token: entry.token,
    })),
  });
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-EQ-Drain, X-EQ-Token');
}

function sendJson(res, status, data) {
  setCors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendText(res, status, text, type, cors) {
  if (cors) setCors(res);
  res.writeHead(status, { 'Content-Type': type || 'text/plain; charset=utf-8' });
  res.end(text);
}

function requestToken(req, u) {
  const header = req.headers['x-eq-token'];
  if (typeof header === 'string' && header) return header;
  const query = u.searchParams.get('token');
  return typeof query === 'string' ? query : '';
}

function requireToken(entry, req, u) {
  const supplied = requestToken(req, u);
  if (!supplied) throw httpError(403, 'missing token');
  if (!tokenEquals(entry.token, supplied)) throw httpError(403, 'invalid token');
}

function makeEntry(ctx, overrides) {
  const meta = ensureProject(ctx);
  const configuredOrigin = typeof meta.origin === 'string' ? meta.origin : '';
  const configuredDrainCmd = typeof meta.drainCmd === 'string' ? meta.drainCmd : '';
  const drainCmd =
    overrides && typeof overrides.drainCmd === 'string'
      ? overrides.drainCmd
      : typeof process.env.EQ_DRAIN_CMD === 'string'
        ? process.env.EQ_DRAIN_CMD
        : configuredDrainCmd || defaultDrainCmd();
  return { ctx, token: meta.token, drainCmd, configuredOrigin };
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
  const allMode = opts.all === true;
  const overlayPath = path.join(__dirname, 'overlay.js');
  const entries = new Map();
  const missed = new Set();
  const drainRunning = new Set();
  const drainChildren = new Map();
  const galleryStreams = new Map();
  const autoDrainOverride = opts.autoDrain === undefined ? undefined : opts.autoDrain === true;
  const autoDrainEnabled = () =>
    autoDrainOverride === undefined ? process.env.EQ_AUTO_DRAIN !== '0' : autoDrainOverride;
  const galleryHeartbeatMs =
    typeof opts.galleryHeartbeatMs === 'number' && Number.isFinite(opts.galleryHeartbeatMs) && opts.galleryHeartbeatMs > 0
      ? opts.galleryHeartbeatMs
      : 15000;
  let singleEntry = null;
  let stateRoot = '';
  let closing = false;

  function scheduleAutoDrain(entry) {
    if (!autoDrainEnabled() || closing) return;
    const ctx = entry.ctx;
    if (!entry.drainCmd) return;
    const pid = ctx.projectId;
    if (drainRunning.has(pid)) return;
    let queued = 0;
    try {
      queued = loadQueue(ctx).filter((t) => t.status === 'queued').length;
    } catch (err) {
      console.error('markit auto-drain queue read failed: ' + err.message);
      return;
    }
    if (!queued) return;
    try {
      startDrain(entry);
    } catch (err) {
      console.error('markit auto-drain failed to start: ' + err.message);
    }
  }

  function onDrainExit(entry) {
    if (!autoDrainEnabled() || closing) return;
    let queued = 0;
    try {
      queued = loadQueue(entry.ctx).filter((t) => t.status === 'queued').length;
    } catch (err) {
      console.error('markit auto-drain queue read failed: ' + err.message);
      return;
    }
    if (queued) scheduleAutoDrain(entry);
  }

  function startDrain(entry) {
    const ctx = entry.ctx;
    if (!entry.drainCmd) {
      return {
        status: 409,
        body: {
          error: 'No drain command configured (install opencode or set EQ_DRAIN_CMD)',
          prompt: 'Drain the markit queue for this project',
        },
      };
    }
    if (drainRunning.has(ctx.projectId)) {
      return { status: 409, body: { error: 'Drain already running' } };
    }
    drainRunning.add(ctx.projectId);
    let child;
    try {
      child = spawn(entry.drainCmd, {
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
      drainRunning.delete(ctx.projectId);
      throw httpError(500, 'could not start drain: ' + err.message);
    }
    drainChildren.set(ctx.projectId, child);
    const cleanupChild = () => {
      drainRunning.delete(ctx.projectId);
      if (drainChildren.get(ctx.projectId) === child) drainChildren.delete(ctx.projectId);
    };
    if (child.stdout) {
      child.stdout.pipe(process.stdout);
      child.stdout.on('error', function () {});
    }
    if (child.stderr) {
      child.stderr.pipe(process.stderr);
      child.stderr.on('error', function () {});
    }
    child.on('error', (err) => {
      console.error('markit drain failed to start: ' + err.message);
      cleanupChild();
    });
    child.on('close', (code) => {
      console.log('markit drain exited with code ' + code);
      cleanupChild();
      onDrainExit(entry);
    });
    const queued = loadQueue(ctx).filter((t) => t.status === 'queued').length;
    return { status: 202, body: { started: true, queued } };
  }

  function addEntry(ctx, overrides) {
    const entry = makeEntry(ctx, overrides);
    entries.set(entry.ctx.projectId, entry);
    return entry;
  }

  function scanStateRoot() {
    let dirents;
    try {
      dirents = fs.readdirSync(stateRoot, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue;
      const dir = path.join(stateRoot, dirent.name);
      const meta = readProjectMeta(path.join(dir, 'project.json'));
      if (!meta || typeof meta.id !== 'string' || typeof meta.path !== 'string') continue;
      if (entries.has(meta.id)) continue;
      const ctx = createContext(meta.path, stateRoot);
      if (ctx.projectId !== meta.id || ctx.projectDir !== dir) continue;
      addEntry(ctx, opts);
    }
  }

  if (allMode) {
    if (opts.project || opts.projectPath) {
      throw new Error('createBridge: use either all or a project context, not both');
    }
    stateRoot = stateRootFor(opts.stateDir);
    scanStateRoot();
  } else {
    const ctx = opts.projectId ? opts : createContext(opts.project || opts.projectPath, opts.stateDir);
    if (!ctx.projectPath || !ctx.projectDir || !ctx.projectId) throw new Error('createBridge: incomplete project context');
    singleEntry = addEntry(ctx, opts);
  }

  function resolveEntry(pid) {
    if (!allMode) {
      return singleEntry && singleEntry.ctx.projectId === pid ? singleEntry : null;
    }
    const existing = entries.get(pid);
    if (existing) return existing;
    if (missed.has(pid)) return null;
    missed.add(pid);
    scanStateRoot();
    return entries.get(pid) || null;
  }

  function allEntries() {
    return Array.from(entries.values());
  }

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

  function originAllowed(origin) {
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)) return true;
    for (const entry of entries.values()) {
      if (entry.configuredOrigin === origin) return true;
    }
    return false;
  }

  async function handle(req, res) {
    const u = new URL(req.url, 'http://127.0.0.1');
    const pathname = u.pathname;
    const method = req.method || 'GET';

    const origin = req.headers.origin;
    if (origin && !originAllowed(origin)) {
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
      const entry = resolveEntry(pid);
      if (!entry) throw httpError(404, 'project not found');
      requireToken(entry, req, u);
      const ctx = entry.ctx;
      const taskId = queueMatch[2] ? dec(queueMatch[2]) : null;
      if (method === 'GET' && !taskId) {
        sendJson(res, 200, loadQueue(ctx));
        return;
      }
      if (method === 'POST' && !taskId) {
        const body = await readBody(req);
        const task = createTask(ctx, body);
        scheduleAutoDrain(entry);
        sendJson(res, 201, task);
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
      const entry = resolveEntry(pid);
      if (!entry) throw httpError(404, 'project not found');
      requireToken(entry, req, u);
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      sendJson(res, 200, listVersions(entry.ctx));
      return;
    }

    const galleryEventsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/gallery-events\/?$/);
    if (galleryEventsMatch) {
      const pid = dec(galleryEventsMatch[1]);
      const entry = resolveEntry(pid);
      if (!entry) throw httpError(404, 'project not found');
      requireToken(entry, req, u);
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      setCors(res);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      let streams = galleryStreams.get(pid);
      if (!streams) {
        streams = new Set();
        galleryStreams.set(pid, streams);
      }
      streams.add(res);
      let cleaned = false;
      const heartbeat = setInterval(() => {
        if (cleaned) return;
        try {
          res.write(': heartbeat\n\n');
        } catch {}
      }, galleryHeartbeatMs);
      if (typeof heartbeat.unref === 'function') heartbeat.unref();
      const cleanupStream = () => {
        if (cleaned) return;
        cleaned = true;
        clearInterval(heartbeat);
        const set = galleryStreams.get(pid);
        if (set) {
          set.delete(res);
          if (!set.size) galleryStreams.delete(pid);
        }
      };
      req.on('close', cleanupStream);
      req.on('error', cleanupStream);
      res.on('close', cleanupStream);
      res.on('error', cleanupStream);
      return;
    }

    const galleryPresenceMatch = pathname.match(/^\/api\/projects\/([^/]+)\/gallery-presence\/?$/);
    if (galleryPresenceMatch) {
      const pid = dec(galleryPresenceMatch[1]);
      const entry = resolveEntry(pid);
      if (!entry) throw httpError(404, 'project not found');
      requireToken(entry, req, u);
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      const streams = galleryStreams.get(pid);
      sendJson(res, 200, { active: Boolean(streams && streams.size) });
      return;
    }

    const drainMatch = pathname.match(/^\/api\/projects\/([^/]+)\/drain\/?$/);
    if (drainMatch) {
      const pid = dec(drainMatch[1]);
      const entry = resolveEntry(pid);
      if (!entry) throw httpError(404, 'project not found');
      requireToken(entry, req, u);
      if (method !== 'POST') throw httpError(405, 'method not allowed');
      if (req.headers['x-eq-drain'] !== 'start') throw httpError(403, 'missing X-EQ-Drain header');
      const result = startDrain(entry);
      sendJson(res, result.status, result.body);
      return;
    }

    const previewMatch = pathname.match(/^\/versions\/([^/]+)\/preview\/?$/);
    if (previewMatch) {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      const pid = u.searchParams.get('project');
      const entry = resolveEntry(pid);
      if (!entry) throw httpError(404, 'project not found');
      requireToken(entry, req, u);
      const ctx = entry.ctx;
      const versionId = dec(previewMatch[1]);
      const version = getVersion(ctx, versionId);
      let html = fs.readFileSync(version.previewPath, 'utf8');
      if (u.searchParams.get('raw') !== '1' && u.searchParams.get('gallery') !== '1') {
        const tag =
          '<script src="/inject.js?project=' + ctx.projectId +
          '&token=' + encodeURIComponent(entry.token) +
          '&version=' + encodeURIComponent(versionId) +
          (u.searchParams.get('gallery') === '1' ? '&gallery=1' : '') + '"></script>';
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
      const entry = resolveEntry(u.searchParams.get('project'));
      if (!entry) throw httpError(404, 'project not found');
      requireToken(entry, req, u);
      sendText(res, 200, galleryPage(entry.ctx, entry.token), 'text/html; charset=utf-8');
      return;
    }

    if (pathname === '/inject.js') {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      const entry = resolveEntry(u.searchParams.get('project'));
      if (!entry) throw httpError(404, 'project not found');
      requireToken(entry, req, u);
      let js;
      try {
        js = layout.injectOverlayAssets(fs.readFileSync(overlayPath, 'utf8'));
      } catch {
        throw httpError(500, 'overlay.js not found next to eq.js');
      }
      sendText(res, 200, js, 'text/javascript; charset=utf-8', true);
      return;
    }

    if (pathname === '/gallery.js') {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      let js;
      try {
        js = fs.readFileSync(path.join(__dirname, 'web', 'gallery.js'), 'utf8');
      } catch {
        throw httpError(500, 'web/gallery.js not found');
      }
      sendText(res, 200, js, 'text/javascript; charset=utf-8', true);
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

    if (pathname === '/') {
      if (method !== 'GET') throw httpError(405, 'method not allowed');
      if (u.searchParams.has('project')) {
        const entry = resolveEntry(u.searchParams.get('project'));
        if (!entry) throw httpError(404, 'project not found');
        requireToken(entry, req, u);
        sendText(res, 200, landingPage(entry.ctx, currentPort(), entry.token), 'text/html; charset=utf-8');
        return;
      }
      sendText(res, 200, indexPage(allEntries(), currentPort()), 'text/html; charset=utf-8');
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
  server.on('close', () => {
    closing = true;
    for (const streams of galleryStreams.values()) {
      for (const res of streams) {
        try {
          res.end();
        } catch {}
      }
    }
    galleryStreams.clear();
    for (const child of drainChildren.values()) {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
    drainChildren.clear();
  });
  server.getProjects = () =>
    allEntries().map((entry) => ({
      projectPath: entry.ctx.projectPath,
      projectId: entry.ctx.projectId,
      token: entry.token,
    }));
  return server;
}

const VALUED_FLAGS = new Set(['project', 'state-dir', 'port', 'file', 'label', 'note', 'reason', 'origin', 'drain-cmd', 'section', 'size', 'proxy', 'proxy-port']);

function parseArgs(argv) {
  const out = { command: null, positionals: [], opts: {} };
  const setOpt = (key, value) => {
    if (key === 'size') {
      if (!Array.isArray(out.opts.size)) out.opts.size = [];
      out.opts.size.push(value);
    } else {
      out.opts[key] = value;
    }
  };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const body = tok.slice(2);
      const eqIdx = body.indexOf('=');
      if (eqIdx >= 0) {
        setOpt(body.slice(0, eqIdx), body.slice(eqIdx + 1));
      } else if (VALUED_FLAGS.has(body) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        setOpt(body, argv[i + 1]);
        i++;
      } else {
        setOpt(body, true);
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

function parsePortOption(raw, fallback, flag) {
  const value = raw === undefined || raw === null ? String(fallback) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(value)) throw new Error(flag + ' must be an integer between 1 and 65535');
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(flag + ' must be an integer between 1 and 65535');
  }
  return port;
}

function fetchGalleryPresence(port, projectId, token) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (active) => {
      if (settled) return;
      settled = true;
      resolve(active);
    };
    let request;
    try {
      request = http.get(
        {
          host: '127.0.0.1',
          port,
          path:
            '/api/projects/' +
            encodeURIComponent(projectId) +
            '/gallery-presence?token=' +
            encodeURIComponent(token),
          headers: { Accept: 'application/json' },
          timeout: 1000,
          agent: false,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            if (res.statusCode !== 200) return finish(false);
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              finish(Boolean(data && data.active === true));
            } catch {
              finish(false);
            }
          });
          res.on('error', () => finish(false));
        }
      );
    } catch {
      return finish(false);
    }
    request.on('timeout', () => {
      try {
        request.destroy();
      } catch {}
      finish(false);
    });
    request.on('error', () => finish(false));
  });
}

function launchGallery(url) {
  const override = process.env.EQ_OPEN_CMD;
  let command;
  let args;
  if (typeof override === 'string' && override.trim()) {
    const parts = override.trim().split(/\s+/);
    command = parts[0];
    args = parts.slice(1).concat(url);
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    return false;
  }
  return true;
}

function printUsage() {
  console.log([
    'Usage: eq <command> --project <path> [--state-dir <dir>]',
    'Commands:',
    '  init --project <path> [--origin http://localhost:5173] [--drain-cmd "..."] [--port 7331]',
    '  url --project <path> [--port 7331]',
    '  open --project <path> [--port 7331]',
    '  serve --project <path> [--port 7331] [--proxy <upstream-url>] [--proxy-port 7340] | serve --all [--port 7331]',
    '  status --project <path>',
    '  list --project <path>',
    '  drain --project <path>',
    '  done <taskId> --project <path> [--note "..."]',
    '  fail <taskId> --project <path> --reason "..."',
    '  reset --project <path>',
    '  publish --project <path> --file <html> --label "..." [--section "..."] [--size "Label=WxH"]... [--note "..."]',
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
      const pj = path.join(ctx.projectDir, 'project.json');
      const meta = ensureProject(ctx);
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
        if (meta.origin !== origin) {
          meta.origin = origin;
          changed = true;
        }
      }
      if (opts['drain-cmd'] !== undefined) {
        if (typeof opts['drain-cmd'] !== 'string' || !opts['drain-cmd'].trim()) {
          throw new Error('--drain-cmd must be a non-empty shell command');
        }
        const cmd = opts['drain-cmd'].trim();
        if (meta.drainCmd !== cmd) {
          meta.drainCmd = cmd;
          changed = true;
        }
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
          '&token=' +
          meta.token +
          '"></script>'
      );
      console.log('gallery: http://127.0.0.1:' + port + '/gallery?project=' + ctx.projectId + '&token=' + meta.token);
      return 0;
    }
    case 'url': {
      const ctx = requireCtx();
      const meta = ensureProject(ctx);
      const port = typeof opts.port === 'string' ? opts.port : '7331';
      console.log('gallery: http://127.0.0.1:' + port + '/gallery?project=' + ctx.projectId + '&token=' + meta.token);
      console.log(
        'snippet: <script src="http://127.0.0.1:' +
          port +
          '/inject.js?project=' +
          ctx.projectId +
          '&token=' +
          meta.token +
          '"></script>'
      );
      return 0;
    }
    case 'open': {
      const ctx = requireCtx();
      const meta = ensureProject(ctx);
      const port = parsePortOption(opts.port, 7331, '--port');
      const url = 'http://127.0.0.1:' + port + '/gallery?project=' + ctx.projectId + '&token=' + meta.token;
      return fetchGalleryPresence(port, ctx.projectId, meta.token).then((active) => {
        if (active) {
          console.log('Gallery already open: ' + url);
          return 0;
        }
        if (!launchGallery(url)) {
          console.error('Could not launch browser; open this URL: ' + url);
          return 1;
        }
        console.log('Opening gallery: ' + url);
        return 0;
      });
    }
    case 'serve': {
      const hasProject = typeof opts.project === 'string' && !!opts.project;
      const all = opts.all === true;
      if ((hasProject && all) || (!hasProject && !all)) {
        throw new Error('serve requires exactly one of --project <path> or --all');
      }
      if (all && opts.proxy !== undefined) {
        throw new Error('--proxy cannot be used with serve --all');
      }
      const port = parsePortOption(opts.port, 7331, '--port');
      let proxyUpstream = '';
      let proxyPort = 7340;
      if (opts.proxy !== undefined) {
        if (typeof opts.proxy !== 'string' || !opts.proxy.trim()) {
          throw new Error('--proxy requires an upstream URL, e.g. http://localhost:5173');
        }
        let upstreamUrl;
        try {
          upstreamUrl = new URL(opts.proxy);
        } catch {
          throw new Error('--proxy must be a valid http(s) URL, e.g. http://localhost:5173');
        }
        if (upstreamUrl.protocol !== 'http:' && upstreamUrl.protocol !== 'https:') {
          throw new Error('--proxy must be an http(s) URL, e.g. http://localhost:5173');
        }
        if (!upstreamUrl.hostname) {
          throw new Error('--proxy must be an http(s) URL, e.g. http://localhost:5173');
        }
        proxyUpstream = upstreamUrl.origin;
        if (opts['proxy-port'] !== undefined) {
          proxyPort = parsePortOption(opts['proxy-port'], 7340, '--proxy-port');
        }
        if (proxyPort === port) {
          throw new Error('--proxy-port must differ from --port');
        }
      } else if (opts['proxy-port'] !== undefined) {
        parsePortOption(opts['proxy-port'], 7340, '--proxy-port');
        throw new Error('--proxy-port requires --proxy <upstream-url>');
      }
      const ctx = hasProject ? createContext(opts.project, stateDir) : null;
      const meta = ctx ? ensureProject(ctx) : null;
      const server = ctx ? createBridge({ ...ctx, port }) : createBridge({ all: true, stateDir, port });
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
        if (ctx) {
          console.log('Project: ' + ctx.projectPath + ' (' + ctx.projectId + ')');
          console.log('Gallery: http://127.0.0.1:' + p + '/gallery?project=' + ctx.projectId + '&token=' + meta.token);
          if (proxyUpstream) {
            const { createProxyServer } = require('./proxy');
            const proxyServer = createProxyServer({
              upstream: proxyUpstream,
              bridgePort: p,
              projectId: ctx.projectId,
              token: meta.token,
            });
            server.on('close', () => {
              try {
                proxyServer.close();
              } catch {}
            });
            proxyServer.on('error', (err) => {
              if (err.code === 'EADDRINUSE') {
                console.error('Proxy port ' + proxyPort + ' already in use. Pass --proxy-port <other>.');
              } else {
                console.error(err.message);
              }
              try {
                server.close();
              } catch {}
              process.exit(1);
            });
            proxyServer.listen(proxyPort, '127.0.0.1', () => {
              console.log('Site proxy: http://127.0.0.1:' + proxyPort + ' -> ' + proxyUpstream);
            });
          }
          return;
        }
        const projects = server.getProjects();
        if (!projects.length) console.log('No initialized projects found.');
        for (const proj of projects) {
          console.log('Project: ' + proj.projectPath + ' (' + proj.projectId + ')');
          console.log('Gallery: http://127.0.0.1:' + p + '/gallery?project=' + proj.projectId + '&token=' + proj.token);
        }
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
          t.id +
            ' ' +
            t.status +
            ' ' +
            t.kind +
            (t.action && t.action !== 'edit' ? ' ' + t.action : '') +
            ' ' +
            t.createdAt +
            ' ' +
            ((t.element && t.element.selector) || '') +
            ' ' +
            t.note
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
        console.log(
          '## ' +
            (i + 1) +
            '. ' +
            t.id +
            ' [' +
            t.kind +
            (t.action && t.action !== 'edit' ? ' ' + t.action : '') +
            '] ' +
            cleanLine(t.note)
        );
        console.log('URL: ' + cleanLine(t.url || '-'));
        if (t.versionId) console.log('Version: ' + t.versionId);
        if (t.match) {
          const classes = Array.isArray(t.match.classes) && t.match.classes.length
            ? '.' + t.match.classes.join('.')
            : '';
          console.log(
            'Match: ' +
              cleanLine(t.match.tag + classes) +
              (typeof t.match.count === 'number' ? ' (count: ' + t.match.count + ')' : '')
          );
        }
        if (t.action === 'text') console.log('New text: ' + cleanLine(t.value || ''));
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
        sizes: opts.size,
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
  Promise.resolve()
    .then(() => runCli(process.argv.slice(2)))
    .then((code) => {
      if (typeof code === 'number' && code !== 0) process.exit(code);
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}

module.exports = {
  projectIdFor,
  createContext,
  createBridge,
  tokenEquals,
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

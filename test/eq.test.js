'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const eq = require('../eq.js');

const EQ = path.join(__dirname, '..', 'eq.js');

function tmpRoot() {
  fs.mkdirSync('/tmp/opencode', { recursive: true });
  return fs.mkdtempSync('/tmp/opencode/eq-test-');
}

function setup() {
  const root = tmpRoot();
  const project = path.join(root, 'project');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(project, { recursive: true });
  const ctx = eq.createContext(project, stateDir);
  return { root, project, stateDir, ctx };
}

function fp(selector) {
  return {
    selector: selector || 'main > div:nth-of-type(2)',
    tag: 'div',
    id: '',
    classes: ['card'],
    text: 'Hello',
    attrs: { 'data-testid': 'hero' },
    rect: { x: 1, y: 2, width: 30, height: 40 },
    path: ['html > body > main > div:nth-of-type(2)'],
  };
}

function runCli(args) {
  return spawnSync(process.execPath, [EQ, ...args], { encoding: 'utf8' });
}

function tokenFor(ctx) {
  eq.loadQueue(ctx);
  return JSON.parse(fs.readFileSync(path.join(ctx.projectDir, 'project.json'), 'utf8')).token;
}

async function withServer(ctx, fn) {
  const server = eq.createBridge(ctx);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  try {
    return await fn(base, port);
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function req(base, method, p, body, token) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers['X-EQ-Token'] = token;
  const res = await fetch(base + p, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
  }
  return { status: res.status, headers: res.headers, text, json };
}

test('project id = first 16 hex of sha256(canonical path), symlink-safe', () => {
  const { root, project, ctx } = setup();
  const expected = crypto.createHash('sha256').update(fs.realpathSync(project)).digest('hex').slice(0, 16);
  assert.equal(ctx.projectId, expected);
  const link = path.join(root, 'link');
  fs.symlinkSync(project, link, 'dir');
  assert.equal(eq.projectIdFor(link), expected);
});

test('init registers project in state only, writes nothing into project', () => {
  const { project, stateDir, ctx } = setup();
  fs.writeFileSync(path.join(project, 'index.html'), '<p>hi</p>');
  const before = fs.readdirSync(project).sort();
  const r = runCli(['init', '--project', project, '--state-dir', stateDir, '--origin', 'http://localhost:5173/']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /markit initialized/);
  assert.ok(r.stdout.includes('serve: node ' + EQ + ' serve --project ' + ctx.projectPath + ' --state-dir ' + ctx.stateDir + ' --port 7331'));
  const meta = JSON.parse(fs.readFileSync(path.join(ctx.projectDir, 'project.json'), 'utf8'));
  assert.match(meta.token, /^[0-9a-f]{32}$/);
  assert.ok(
    r.stdout.includes(
      'snippet: <script src="http://127.0.0.1:7331/inject.js?project=' + ctx.projectId + '&token=' + meta.token + '"></script>'
    )
  );
  assert.ok(r.stdout.includes('gallery: http://127.0.0.1:7331/gallery?project=' + ctx.projectId + '&token=' + meta.token));
  assert.ok(!r.stdout.includes('bookmarklet'));
  assert.deepEqual(fs.readdirSync(project).sort(), before);
  assert.equal(meta.origin, 'http://localhost:5173');
  assert.equal(meta.id, ctx.projectId);
});

test('EQ_STATE_DIR overrides the default state root', () => {
  const { project, stateDir } = setup();
  const prev = process.env.EQ_STATE_DIR;
  process.env.EQ_STATE_DIR = stateDir;
  try {
    assert.equal(eq.createContext(project).stateDir, path.resolve(stateDir));
  } finally {
    if (prev === undefined) delete process.env.EQ_STATE_DIR;
    else process.env.EQ_STATE_DIR = prev;
  }
});

test('CRUD round-trip persists to disk', () => {
  const { ctx } = setup();
  const a = eq.createTask(ctx, { note: 'first', url: 'http://localhost/', element: fp('#a') });
  const b = eq.createTask(ctx, { note: 'second', element: fp('div') });
  assert.match(a.id, /^[0-9a-f]{8}$/);
  assert.notEqual(a.id, b.id);
  assert.equal(a.status, 'queued');
  assert.equal(a.versionId, null);
  assert.equal(a.kind, 'edit');
  assert.equal(a.action, 'edit');
  assert.equal(a.claimedAt, null);
  const reloaded = eq.createContext(ctx.projectPath, ctx.stateDir);
  const list = eq.loadQueue(reloaded);
  assert.deepEqual(list.map((t) => t.id), [a.id, b.id]);
  assert.equal(list[0].element.selector, '#a');
  const edited = eq.editTaskNote(ctx, a.id, 'first edited');
  assert.equal(edited.note, 'first edited');
  const removed = eq.deleteTask(ctx, b.id);
  assert.equal(removed.id, b.id);
  assert.deepEqual(eq.loadQueue(ctx).map((t) => t.id), [a.id]);
});

test('element visual snapshot is normalized and capped', () => {
  const { ctx } = setup();
  const descendants = Array.from({ length: 35 }, (_, i) => ({
    selector: '.d' + i,
    tag: 'div',
    classes: ['d'],
    style: { background: 'rgb(255, 255, 255)' },
  }));
  descendants.splice(1, 0, { selector: '.empty', style: {} });
  const t = eq.createTask(ctx, {
    note: 'visual',
    element: {
      ...fp('#card'),
      rect: { x: 11, y: 22, width: 30, height: 40 },
      visual: {
        style: {
          background: 'rgb(255, 255, 255)',
          border: '1px solid #000',
          boxShadow: '0 1px 2px #000',
          ignored: 'x',
        },
        pseudo: { '::after': { filter: 'blur(7px)', display: '' } },
        descendants,
      },
    },
  });
  assert.equal(t.element.rect.x, 11);
  assert.equal(t.element.rect.y, 22);
  assert.deepEqual(t.element.visual.style, {
    background: 'rgb(255, 255, 255)',
    border: '1px solid #000',
    boxShadow: '0 1px 2px #000',
  });
  assert.deepEqual(t.element.visual.pseudo, { '::after': { filter: 'blur(7px)' } });
  assert.equal(t.element.visual.descendants.length, 30);
  assert.ok(t.element.visual.descendants.every((d) => d.selector !== '.empty'));
  const plain = eq.createTask(ctx, { note: 'plain', element: fp('#plain') });
  assert.equal(plain.element.visual, undefined);
});

test('create validation: missing note/element/selector, bad kind', () => {
  const { ctx } = setup();
  assert.throws(() => eq.createTask(ctx, { element: fp() }), /note required/);
  assert.throws(() => eq.createTask(ctx, { note: 'x' }), /element required/);
  assert.throws(() => eq.createTask(ctx, { note: 'x', element: {} }), /selector required/);
  assert.throws(() => eq.createTask(ctx, { note: 'x', element: fp(), kind: 'nope' }), /kind/);
  assert.throws(() => eq.createTask(ctx, { note: 'x', element: fp(), action: 'bogus' }), /action/);
  assert.throws(() => eq.createTask(ctx, { note: '  ', element: fp() }), /note required/);
});

test('FIFO claim, double drain claims nothing twice', () => {
  const { ctx } = setup();
  const a = eq.createTask(ctx, { note: 'a', element: fp('#a') });
  const b = eq.createTask(ctx, { note: 'b', element: fp('#b') });
  const claimed = eq.claimQueued(ctx);
  assert.deepEqual(claimed.map((t) => t.id), [a.id, b.id]);
  assert.ok(claimed.every((t) => t.status === 'claimed' && t.claimedAt));
  assert.deepEqual(eq.claimQueued(ctx), []);
  const c = eq.createTask(ctx, { note: 'c', element: fp('#c') });
  assert.deepEqual(eq.claimQueued(ctx).map((t) => t.id), [c.id]);
});

test('done/fail keep agentNote; claimed-only edit/delete rejected; reset re-queues', () => {
  const { ctx } = setup();
  const a = eq.createTask(ctx, { note: 'a', element: fp('#a') });
  const b = eq.createTask(ctx, { note: 'b', element: fp('#b') });
  eq.claimQueued(ctx);
  assert.throws(() => eq.editTaskNote(ctx, a.id, 'x'), (e) => e.status === 409);
  assert.throws(() => eq.deleteTask(ctx, a.id), (e) => e.status === 409);
  const done = eq.markDone(ctx, a.id, 'applied');
  assert.equal(done.status, 'done');
  assert.equal(done.agentNote, 'applied');
  const failed = eq.markFailed(ctx, b.id, 'selector gone');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.agentNote, 'selector gone');
  const c = eq.createTask(ctx, { note: 'c', element: fp('#c') });
  eq.claimQueued(ctx);
  assert.equal(eq.resetClaimed(ctx), 1);
  const reloaded = eq.loadQueue(ctx);
  const rc = reloaded.find((t) => t.id === c.id);
  assert.equal(rc.status, 'queued');
  assert.equal(rc.claimedAt, null);
  assert.equal(reloaded.find((t) => t.id === a.id).agentNote, 'applied');
});

test('fail requires reason; unknown task 404', () => {
  const { ctx } = setup();
  const a = eq.createTask(ctx, { note: 'a', element: fp() });
  eq.claimQueued(ctx);
  assert.throws(() => eq.markFailed(ctx, a.id, ''), /reason required/);
  assert.throws(() => eq.markDone(ctx, 'deadbeef', ''), (e) => e.status === 404);
});

test('atomic write leaves valid JSON and no temp files', () => {
  const { ctx } = setup();
  eq.createTask(ctx, { note: 'a', element: fp() });
  eq.createTask(ctx, { note: 'b', element: fp() });
  const raw = fs.readFileSync(path.join(ctx.projectDir, 'queue.json'), 'utf8');
  const parsed = JSON.parse(raw);
  assert.equal(parsed.length, 2);
  const leftovers = fs.readdirSync(ctx.projectDir).filter((f) => f.includes('.tmp-'));
  assert.deepEqual(leftovers, []);
  const pj = JSON.parse(fs.readFileSync(path.join(ctx.projectDir, 'project.json'), 'utf8'));
  assert.equal(pj.path, ctx.projectPath);
  assert.equal(pj.id, ctx.projectId);
});

test('CLI status/list/drain/done/fail/reset semantics', () => {
  const { project, stateDir } = setup();
  const base = ['--project', project, '--state-dir', stateDir];
  let r = runCli(['drain', ...base]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /No queued tasks/);

  const ctx = eq.createContext(project, stateDir);
  const a = eq.createTask(ctx, { note: 'alpha note', url: 'http://localhost/a', element: fp('#alpha') });
  const b = eq.createTask(ctx, { note: 'beta note', element: fp('#beta') });

  r = runCli(['status', ...base]);
  assert.match(r.stdout, /queued: 2/);
  r = runCli(['list', ...base]);
  assert.ok(r.stdout.indexOf(a.id) < r.stdout.indexOf(b.id));

  r = runCli(['drain', ...base]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.indexOf('alpha note') < r.stdout.indexOf('beta note'), 'FIFO order in drain output');
  assert.match(r.stdout, /#alpha/);
  r = runCli(['drain', ...base]);
  assert.match(r.stdout, /No queued tasks/);

  r = runCli(['done', a.id, ...base, '--note', 'ok']);
  assert.equal(r.status, 0, r.stderr);
  r = runCli(['fail', b.id, ...base, '--reason', 'gone']);
  assert.equal(r.status, 0, r.stderr);
  r = runCli(['status', ...base]);
  assert.match(r.stdout, /done: 1/);
  assert.match(r.stdout, /failed: 1/);

  const c = eq.createTask(ctx, { note: 'c', element: fp('#c') });
  eq.claimQueued(ctx);
  r = runCli(['reset', ...base]);
  assert.match(r.stdout, /Returned 1/);
  assert.equal(eq.loadQueue(ctx).find((t) => t.id === c.id).status, 'queued');
  assert.deepEqual(fs.readdirSync(project), [], 'zero files inside project');
});

test('CLI without --project fails; unknown command fails', () => {
  const r1 = runCli(['status']);
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /--project/);
  const { project, stateDir } = setup();
  const r2 = runCli(['bogus', '--project', project, '--state-dir', stateDir]);
  assert.equal(r2.status, 1);
});

test('HTTP queue CRUD + validation + wrong project + claimed patch/delete', async () => {
  const { ctx } = setup();
  const token = tokenFor(ctx);
  await withServer(ctx, async (base) => {
    const q = '/api/projects/' + ctx.projectId + '/queue';
    let r = await req(base, 'GET', q, undefined, token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, []);

    r = await req(base, 'POST', q, { element: fp() }, token);
    assert.equal(r.status, 400);
    r = await req(base, 'POST', q, { note: 'x' }, token);
    assert.equal(r.status, 400);
    r = await req(base, 'POST', '/api/projects/0000000000000000/queue', { note: 'x', element: fp() }, token);
    assert.equal(r.status, 404);
    r = await req(base, 'GET', '/api/projects/0000000000000000/queue', undefined, token);
    assert.equal(r.status, 404);

    r = await req(base, 'POST', q, { note: 'via http', url: 'http://localhost/', element: fp('#http') }, token);
    assert.equal(r.status, 201, r.text);
    const task = r.json;
    assert.equal(task.status, 'queued');

    r = await req(base, 'PATCH', q + '/' + task.id, { note: 'edited via http' }, token);
    assert.equal(r.status, 200);
    assert.equal(r.json.note, 'edited via http');

    eq.claimQueued(ctx);
    r = await req(base, 'PATCH', q + '/' + task.id, { note: 'nope' }, token);
    assert.equal(r.status, 409);
    r = await req(base, 'DELETE', q + '/' + task.id, undefined, token);
    assert.equal(r.status, 409);

    const t2 = eq.createTask(ctx, { note: 'del', element: fp('#del') });
    r = await req(base, 'DELETE', q + '/' + t2.id, undefined, token);
    assert.equal(r.status, 200);
    r = await req(base, 'GET', q, undefined, token);
    assert.deepEqual(r.json.map((t) => t.id), [task.id]);
  });
});

test('HTTP landing snippet, inject.js, CORS preflight', async () => {
  const { ctx } = setup();
  const token = tokenFor(ctx);
  await withServer(ctx, async (base, port) => {
    let r = await req(base, 'GET', '/');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    assert.ok(r.text.includes(ctx.projectId));
    assert.ok(r.text.includes(ctx.projectPath));
    assert.ok(r.text.includes('/gallery?project=' + ctx.projectId + '&token=' + token));

    r = await req(base, 'GET', '/?project=' + ctx.projectId + '&token=' + token);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    assert.ok(!r.text.includes('javascript:'));
    assert.ok(
      r.text.includes(
        '&lt;script src=&quot;http://127.0.0.1:' +
          port +
          '/inject.js?project=' +
          ctx.projectId +
          '&amp;token=' +
          token +
          '&quot;&gt;&lt;/script&gt;'
      )
    );
    assert.ok(r.text.includes('href="/gallery?project=' + ctx.projectId + '&token=' + token + '"'));
    assert.ok(r.text.includes('class="logo"'));
    assert.ok(r.text.includes('href="/favicon.svg"'));

    r = await req(base, 'GET', '/logo-amber.svg');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /image\/svg\+xml/);
    assert.ok(r.text.includes('#FFC46B'));

    r = await req(base, 'GET', '/favicon.svg');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /image\/svg\+xml/);

    r = await req(base, 'GET', '/favicon.ico');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/x-icon');

    r = await req(base, 'GET', '/inject.js?project=' + ctx.projectId + '&token=' + token);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.match(r.headers.get('content-type'), /text\/javascript/);
    assert.ok(r.text.includes('markit-host'));
    assert.ok(r.text.includes('id="eq-ball"'));
    assert.ok(r.text.includes('ICONS.markit'));
    assert.ok(r.text.includes('id="eq-act-delete"'));
    assert.ok(r.text.includes('id="eq-act-text"'));
    assert.ok(r.text.includes('id="eq-act-duplicate"'));
    assert.ok(r.text.includes('ICONS.text'));
    assert.ok(r.text.includes('ICONS.duplicate'));
    assert.ok(r.text.includes('function positionSel'));
    assert.ok(r.text.includes('selEl.style.top'));
    assert.ok(r.text.includes('id="editBlock" hidden'));
    assert.ok(r.text.includes('submitTask(true)'));
    assert.ok(r.text.includes('id="eq-apply"'));
    assert.ok(r.text.includes('function apiFetch'));
    assert.ok(r.text.includes("headers['X-EQ-Token'] = token"));
    assert.ok(r.text.includes("var token = base.searchParams.get('token')"));
    assert.ok(r.text.includes('function startInlineEdit'));
    assert.ok(r.text.includes('function finishInlineEdit'));
    assert.ok(r.text.includes('function elementRect'));
    assert.ok(r.text.includes('function bindGalleryFrame'));
    assert.ok(r.text.includes('function activeVersionId'));
    assert.ok(r.text.includes("gFrame.addEventListener('load'"));
    assert.ok(r.text.includes("'plaintext-only'"));
    assert.ok(r.text.includes("action: 'text'"));
    assert.ok(r.text.includes("Change text to"));
    assert.ok(r.text.includes("action: 'duplicate'"));
    assert.ok(r.text.includes('Duplicate this element'));
    assert.ok(r.text.includes('nested markup'));
    assert.ok(r.text.includes('grid-template-columns:1fr 1fr'));
    assert.ok(r.text.includes('#sel.choice{width:300px}'));
    assert.ok(!r.text.includes('selInfo'));
    assert.ok(!r.text.includes('applyRow'));
    assert.ok(!r.text.includes('id="cancel"'));
    assert.ok(r.text.includes("e.key === 'Enter'"));
    assert.ok(r.text.includes('#actRow[hidden]'));
    assert.ok(r.text.includes('.acts[hidden]'));
    assert.ok(r.text.includes("t.status !== 'done'"));
    assert.ok(r.text.includes('setInterval(loadQueue, 3000)'));
    assert.ok(r.text.includes("'processing'"));
    assert.ok(r.text.includes('eqPulse'));
    assert.ok(r.text.includes('origActs.hidden'));
    assert.ok(r.text.includes('eqRing'));
    assert.ok(r.text.includes('#eq-badge.run'));
    assert.ok(r.text.includes('function flashDone'));
    const overlaySrc = fs.readFileSync(path.join(__dirname, '..', 'overlay.js'), 'utf8');
    const layoutSrc = require(path.join(__dirname, '..', 'web', 'layout.js'));
    assert.ok(r.text === layoutSrc.injectOverlayAssets(overlaySrc));
    assert.ok(r.text.includes('--accent:#ffc46b'));
    assert.ok(!r.text.includes('/*__THEME_CSS__*/'));
    assert.ok(!r.text.includes('/*__OVERLAY_CSS__*/'));

    r = await req(base, 'GET', '/inject.js?project=' + ctx.projectId);
    assert.equal(r.status, 403);
    r = await req(base, 'GET', '/inject.js?project=' + ctx.projectId + '&token=wrong');
    assert.equal(r.status, 403);
    r = await req(base, 'GET', '/inject.js?project=0000000000000000');
    assert.equal(r.status, 404);

    const pre = await fetch(base + '/api/projects/' + ctx.projectId + '/queue', { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.match(pre.headers.get('access-control-allow-headers'), /X-EQ-Drain/);
    assert.match(pre.headers.get('access-control-allow-headers'), /X-EQ-Token/);
  });
});

test('drain endpoint: 403 without header, 409 without command, 202 with drainCmd', async () => {
  const prevEnv = process.env.EQ_DRAIN_CMD;
  process.env.EQ_DRAIN_CMD = '';
  try {
    const { ctx } = setup();
    const token = tokenFor(ctx);
    await withServer(ctx, async (base) => {
      const url = base + '/api/projects/' + ctx.projectId + '/drain';
      let r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EQ-Token': token },
        body: '{}',
      });
      assert.equal(r.status, 403);
      r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EQ-Drain': 'start' },
        body: '{}',
      });
      assert.equal(r.status, 403);
      r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EQ-Token': token, 'X-EQ-Drain': 'start' },
        body: '{}',
      });
      assert.equal(r.status, 409);
      const d = await r.json();
      assert.ok(d.prompt);
    });
  } finally {
    if (prevEnv !== undefined) process.env.EQ_DRAIN_CMD = prevEnv;
  }
  const ctx2 = setup().ctx;
  ctx2.drainCmd = 'true';
  const token2 = tokenFor(ctx2);
  await withServer(ctx2, async (base) => {
    const r = await fetch(base + '/api/projects/' + ctx2.projectId + '/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-EQ-Token': token2, 'X-EQ-Drain': 'start' },
      body: '{}',
    });
    assert.equal(r.status, 202);
    const d = await r.json();
    assert.equal(d.started, true);
  });
});

test('bridge accepts origin configured by init, rejects other origins', async () => {
  const { project, stateDir, ctx } = setup();
  const r = runCli(['init', '--project', project, '--state-dir', stateDir, '--origin', 'http://dev.test:5173/path']);
  assert.equal(r.status, 0, r.stderr);
  const token = JSON.parse(fs.readFileSync(path.join(ctx.projectDir, 'project.json'), 'utf8')).token;
  await withServer(ctx, async (base) => {
    const url = base + '/api/projects/' + ctx.projectId + '/queue';
    let res = await fetch(url, { headers: { Origin: 'http://dev.test:5173', 'X-EQ-Token': token } });
    assert.equal(res.status, 200);
    res = await fetch(url, { headers: { Origin: 'http://other.test:5173', 'X-EQ-Token': token } });
    assert.equal(res.status, 403);
  });
});

test('drain defaults to opencode on PATH when EQ_DRAIN_CMD is unset', async () => {
  const { root, project, ctx } = setup();
  const token = tokenFor(ctx);
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const out = path.join(root, 'agent-out.txt');
  const agent = path.join(bin, 'opencode');
  fs.writeFileSync(
    agent,
    '#!/bin/sh\n' +
      'printf "%s\\n" "$@" > "$MARKIT_TEST_AGENT_OUT"\n' +
      'printf "%s\\n" "$PWD" >> "$MARKIT_TEST_AGENT_OUT"\n'
  );
  fs.chmodSync(agent, 0o755);
  const prevEnv = process.env.EQ_DRAIN_CMD;
  const prevPath = process.env.PATH;
  const prevOut = process.env.MARKIT_TEST_AGENT_OUT;
  delete process.env.EQ_DRAIN_CMD;
  process.env.PATH = bin + path.delimiter + prevPath;
  process.env.MARKIT_TEST_AGENT_OUT = out;
  try {
    await withServer(ctx, async (base) => {
      const res = await fetch(base + '/api/projects/' + ctx.projectId + '/drain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EQ-Token': token, 'X-EQ-Drain': 'start' },
        body: '{}',
      });
      assert.equal(res.status, 202);
      let raw = null;
      for (let i = 0; i < 100 && raw === null; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        try {
          raw = fs.readFileSync(out, 'utf8');
        } catch {}
      }
      assert.ok(raw, 'default agent ran');
      assert.deepEqual(raw.trimEnd().split('\n'), [
        'run',
        '--auto',
        'Drain the markit queue for this project',
        ctx.projectPath,
      ]);
    });
  } finally {
    if (prevEnv === undefined) delete process.env.EQ_DRAIN_CMD;
    else process.env.EQ_DRAIN_CMD = prevEnv;
    process.env.PATH = prevPath;
    if (prevOut === undefined) delete process.env.MARKIT_TEST_AGENT_OUT;
    else process.env.MARKIT_TEST_AGENT_OUT = prevOut;
  }
});

test('init persists any custom agent command and bridge runs it', async () => {
  const { root, project, stateDir, ctx } = setup();
  const out = path.join(root, 'custom-agent.json');
  const script = path.join(root, 'custom-agent.js');
  fs.writeFileSync(
    script,
    'require("node:fs").writeFileSync(' +
      JSON.stringify(out) +
      ', JSON.stringify({argv:process.argv.slice(2),project:process.env.EQ_PROJECT,state:process.env.EQ_STATE_DIR,cwd:process.cwd()}))'
  );
  const cmd = JSON.stringify(process.execPath) + ' ' + JSON.stringify(script) + ' --run-queue';
  const r = runCli(['init', '--project', project, '--state-dir', stateDir, '--drain-cmd', cmd]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('drain: ' + cmd));
  const meta = JSON.parse(fs.readFileSync(path.join(ctx.projectDir, 'project.json'), 'utf8'));
  assert.equal(meta.drainCmd, cmd);
  const token = meta.token;

  const prevEnv = process.env.EQ_DRAIN_CMD;
  delete process.env.EQ_DRAIN_CMD;
  try {
    await withServer(ctx, async (base) => {
      const res = await fetch(base + '/api/projects/' + ctx.projectId + '/drain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EQ-Token': token, 'X-EQ-Drain': 'start' },
        body: '{}',
      });
      assert.equal(res.status, 202);
      let raw = null;
      for (let i = 0; i < 100 && raw === null; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        try {
          raw = fs.readFileSync(out, 'utf8');
        } catch {}
      }
      assert.ok(raw, 'custom agent ran');
      const seen = JSON.parse(raw);
      assert.deepEqual(seen.argv, ['--run-queue']);
      assert.equal(seen.project, ctx.projectPath);
      assert.equal(seen.state, ctx.stateDir);
      assert.equal(seen.cwd, ctx.projectPath);
    });

    process.env.EQ_DRAIN_CMD = '';
    await withServer(ctx, async (base) => {
      const res = await fetch(base + '/api/projects/' + ctx.projectId + '/drain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EQ-Token': token, 'X-EQ-Drain': 'start' },
        body: '{}',
      });
      assert.equal(res.status, 409);
      const d = await res.json();
      assert.ok(d.prompt);
    });
  } finally {
    if (prevEnv === undefined) delete process.env.EQ_DRAIN_CMD;
    else process.env.EQ_DRAIN_CMD = prevEnv;
  }
});

test('drain child inherits state dir and CLI path', async () => {
  const { root, ctx } = setup();
  const token = tokenFor(ctx);
  const out = path.join(root, 'drain-env.json');
  const script = path.join(root, 'drain-env.js');
  fs.writeFileSync(
    script,
    'require("node:fs").writeFileSync(' +
      JSON.stringify(out) +
      ', JSON.stringify({cli:process.env.EQ_CLI,project:process.env.EQ_PROJECT,projectId:process.env.EQ_PROJECT_ID,state:process.env.EQ_STATE_DIR,cwd:process.cwd()}))'
  );
  ctx.drainCmd = JSON.stringify(process.execPath) + ' ' + JSON.stringify(script);
  await withServer(ctx, async (base) => {
    const res = await fetch(base + '/api/projects/' + ctx.projectId + '/drain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-EQ-Token': token, 'X-EQ-Drain': 'start' },
      body: '{}',
    });
    assert.equal(res.status, 202);
    let raw = null;
    for (let i = 0; i < 100 && raw === null; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      try {
        raw = fs.readFileSync(out, 'utf8');
      } catch {}
    }
    assert.ok(raw, 'drain child wrote env');
    const seen = JSON.parse(raw);
    assert.equal(seen.cli, EQ);
    assert.equal(seen.project, ctx.projectPath);
    assert.equal(seen.projectId, ctx.projectId);
    assert.equal(seen.state, ctx.stateDir);
    assert.equal(seen.cwd, ctx.projectPath);
  });
});

test('stale queue lock is recovered', () => {
  const { ctx } = setup();
  const lock = path.join(ctx.projectDir, 'queue.json.lock');
  fs.mkdirSync(ctx.projectDir, { recursive: true });
  fs.writeFileSync(lock, '999999');
  const old = new Date(Date.now() - 10000);
  fs.utimesSync(lock, old, old);
  const task = eq.createTask(ctx, { note: 'after crash', element: { selector: '#x' } });
  assert.equal(task.status, 'queued');
  assert.equal(fs.existsSync(lock), false);
});

test('concurrent CLI writers do not lose queued tasks', async () => {
  const { project, stateDir, ctx } = setup();
  const mod = path.join(__dirname, '..', 'eq.js');
  const code =
    'const eq=require(' + JSON.stringify(mod) + ');' +
    'const ctx=eq.createContext(process.argv[1],process.argv[2]);' +
    'const tag=process.argv[3];' +
    'for(let i=0;i<10;i++)eq.createTask(ctx,{note:tag+i,element:{selector:"#"+tag+i}});';
  const run = (tag) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', code, project, stateDir, tag], { stdio: 'inherit' });
      child.on('error', reject);
      child.on('close', (c) => (c === 0 ? resolve() : reject(new Error('worker exit ' + c))));
    });
  await Promise.all([run('a'), run('b')]);
  assert.equal(eq.loadQueue(ctx).length, 20);
  assert.equal(fs.existsSync(path.join(ctx.projectDir, 'queue.json.lock')), false);
});

test('versions: publish copies preview + meta, list order, CLI publish/versions', () => {
  const { root, project, stateDir, ctx } = setup();
  const srcDir = path.join(root, 'src');
  fs.mkdirSync(srcDir);
  const f1 = path.join(srcDir, 'v1.html');
  const f2 = path.join(srcDir, 'v2.html');
  fs.writeFileSync(f1, '<html><body><h1>One</h1></body></html>');
  fs.writeFileSync(f2, '<html><body><h1>Two</h1></body></html>');

  const r1 = runCli(['publish', '--project', project, '--state-dir', stateDir, '--file', f1, '--label', 'First']);
  assert.equal(r1.status, 0, r1.stderr);
  const id1 = r1.stdout.trim();
  assert.match(id1, /^[0-9a-f]{12}$/);
  const meta2 = eq.publishVersion(ctx, { file: f2, label: 'Second', note: 'alt' });
  const list = eq.listVersions(ctx);
  assert.deepEqual(list.map((v) => v.id), [id1, meta2.id]);
  assert.equal(list[0].label, 'First');
  assert.equal(list[0].sourceFilename, 'v1.html');
  assert.equal(list[1].note, 'alt');
  const stored = fs.readFileSync(path.join(ctx.projectDir, 'versions', id1, 'preview.html'), 'utf8');
  assert.equal(stored, '<html><body><h1>One</h1></body></html>');
  assert.ok(!fs.existsSync(path.join(project, 'versions')));

  const r2 = runCli(['versions', '--project', project, '--state-dir', stateDir]);
  assert.ok(r2.stdout.indexOf(id1) < r2.stdout.indexOf(meta2.id));

  const rc = runCli(['versions', '--clear', '--project', project, '--state-dir', stateDir]);
  assert.equal(rc.status, 0, rc.stderr);
  assert.match(rc.stdout, /Cleared 2 versions\./);
  assert.deepEqual(eq.listVersions(ctx), []);
  assert.equal(fs.existsSync(path.join(ctx.projectDir, 'versions', id1)), false);
  assert.equal(fs.existsSync(path.join(ctx.projectDir, 'versions', meta2.id)), false);
  assert.ok(!fs.existsSync(path.join(project, 'versions')));
  const meta3 = eq.publishVersion(ctx, { file: f1, label: 'Fresh' });
  assert.deepEqual(eq.listVersions(ctx).map((v) => v.id), [meta3.id]);
});

test('versions: sections publish via CLI and group gallery buttons', async () => {
  const { root, project, stateDir, ctx } = setup();
  const srcDir = path.join(root, 'src');
  fs.mkdirSync(srcDir);
  const files = {};
  for (const name of ['hero-a', 'hero-b', 'pricing-a']) {
    files[name] = path.join(srcDir, name + '.html');
    fs.writeFileSync(files[name], '<html><body>' + name + '</body></html>');
  }
  const r1 = runCli([
    'publish', '--project', project, '--state-dir', stateDir,
    '--file', files['hero-a'], '--section', 'Hero', '--label', 'Calm',
  ]);
  assert.equal(r1.status, 0, r1.stderr);
  const heroA = r1.stdout.trim();
  const heroB = eq.publishVersion(ctx, { file: files['hero-b'], label: 'Bold', section: 'Hero' });
  const pricingA = eq.publishVersion(ctx, { file: files['pricing-a'], label: 'Simple', section: 'Pricing' });
  const plain = eq.publishVersion(ctx, { file: files['hero-a'], label: 'Plain' });
  assert.equal(eq.listVersions(ctx)[0].section, 'Hero');
  assert.equal(plain.section, null);
  assert.equal(eq.listVersions(ctx).filter((v) => v.section === 'Hero').length, 2);

  const listed = runCli(['versions', '--project', project, '--state-dir', stateDir]);
  assert.match(listed.stdout, /\[Hero\] Calm/);
  assert.match(listed.stdout, /\[Pricing\] Simple/);

  const token = tokenFor(ctx);
  await withServer(ctx, async (base) => {
    const r = await req(base, 'GET', '/gallery?project=' + ctx.projectId + '&token=' + token);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('var TOKEN="' + token + '"'));
    assert.equal((r.text.match(/class="ver-panel"/g) || []).length, 0, 'no separate section containers');
    assert.equal((r.text.match(/class="ver-group"/g) || []).length, 3, 'categories in floating panel');
    assert.equal((r.text.match(/class="preview-frame"/g) || []).length, 1, 'one full-width preview');
    assert.equal((r.text.match(/class="gallery-panel"/g) || []).length, 1, 'one floating panel');
    assert.ok(r.text.includes('class="gallery-panel"'), 'panel exists');
    assert.ok(r.text.includes('id="gallery-panel"'), 'panel id');
    assert.ok(r.text.includes('hidden>'), 'panel closed by default');
    assert.equal((r.text.match(/class="gallery-ball"/g) || []).length, 1, 'one floating ball');
    assert.ok(r.text.includes('class="ver-btn active" aria-pressed="true" data-id="' + plain.id + '"'), 'latest version active');
    assert.equal((r.text.match(/class="ver-btn active"/g) || []).length, 1, 'single active version');
    assert.ok(r.text.includes('id="ver-group-0">Hero</h2>'), 'Hero heading');
    assert.ok(r.text.includes('id="ver-group-1">Pricing</h2>'), 'Pricing heading');
    assert.ok(r.text.includes('id="ver-group-2">Other</h2>'), 'Ungrouped heading');
    assert.ok(r.text.indexOf('Hero</h2>') < r.text.indexOf(heroA));
    assert.ok(r.text.indexOf(heroA) < r.text.indexOf(heroB.id));
    assert.ok(r.text.indexOf('Hero</h2>') < r.text.indexOf('Pricing</h2>'));
    assert.ok(r.text.indexOf('Pricing</h2>') < r.text.indexOf(pricingA.id));
    assert.ok(r.text.includes('"section":"Hero"'));

    const api = await req(base, 'GET', '/api/projects/' + ctx.projectId + '/versions', undefined, token);
    assert.equal(api.json.find((v) => v.id === pricingA.id).section, 'Pricing');
  });
});

test('versions: publish stores prepared sizes and gallery shows size button list', async () => {
  const { root, project, stateDir, ctx } = setup();
  const srcDir = path.join(root, 'src');
  fs.mkdirSync(srcDir);
  const a = path.join(srcDir, 'a.html');
  const b = path.join(srcDir, 'b.html');
  fs.writeFileSync(a, '<html><body>a</body></html>');
  fs.writeFileSync(b, '<html><body>b</body></html>');

  const bare = eq.publishVersion(ctx, { file: b, label: 'Bare', sizes: ['768x1024'] });
  assert.deepEqual(bare.sizes, [{ label: '768×1024', width: 768, height: 1024 }]);

  const r1 = runCli([
    'publish', '--project', project, '--state-dir', stateDir,
    '--file', a, '--label', 'Calm',
    '--size', 'Desktop=1440x900', '--size', 'Mobile=390×844',
  ]);
  assert.equal(r1.status, 0, r1.stderr);
  const first = eq.listVersions(ctx).find((v) => v.label === 'Calm');
  assert.deepEqual(first.sizes, [
    { label: 'Desktop', width: 1440, height: 900 },
    { label: 'Mobile', width: 390, height: 844 },
  ]);

  const bad = runCli([
    'publish', '--project', project, '--state-dir', stateDir,
    '--file', a, '--label', 'Bad', '--size', 'nonsense',
  ]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /--size must look like/);

  const badRange = runCli([
    'publish', '--project', project, '--state-dir', stateDir,
    '--file', a, '--label', 'Bad2', '--size', 'Huge=99999x900',
  ]);
  assert.notEqual(badRange.status, 0);
  assert.match(badRange.stderr, /between 1 and 10000/);

  const token = tokenFor(ctx);
  await withServer(ctx, async (base) => {
    const api = await req(base, 'GET', '/api/projects/' + ctx.projectId + '/versions', undefined, token);
    assert.equal(api.status, 200);
    assert.deepEqual(api.json.find((v) => v.label === 'Calm').sizes, first.sizes);

    const r = await req(base, 'GET', '/gallery?project=' + ctx.projectId + '&token=' + token);
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes('<select'));
    assert.ok(r.text.includes('class="size-buttons"'));
    assert.ok(r.text.includes('data-id="' + first.id + '"'));
    assert.ok(!r.text.includes('class="size-btn'), 'size buttons rendered once by client');
    assert.ok(r.text.includes('"sizes":[{"label":"Desktop","width":1440,"height":900}'));
    assert.ok(r.text.includes('src="/gallery.js"'));
    const js = await req(base, 'GET', '/gallery.js');
    assert.equal(js.status, 200);
    assert.ok(js.text.includes('function applySize(size)'));
    assert.ok(js.text.includes('function renderSizes(v)'));
    assert.ok(js.text.includes("(s.label || '') + '|' + s.width + 'x' + s.height"));
    assert.ok(js.text.includes("s.label + ' · ' + s.width + '×' + s.height"));
    assert.ok(js.text.includes("var TOKEN = window.TOKEN || ''"));
    assert.ok(js.text.includes("'&token='"));
    assert.ok(js.text.includes('encodeURIComponent(TOKEN)'));
    assert.ok(js.text.includes("'X-EQ-Token': TOKEN"));
    assert.ok(js.text.includes('function checkVersions'));
    assert.ok(js.text.includes('/versions'));
    assert.ok(js.text.includes('setInterval(checkVersions, 1500)'));
    assert.ok(js.text.includes('location.reload()'));
  });
});

test('preview route injects overlay unless raw=1; gallery renders; version task persists versionId/kind', async () => {
  const { root, project, ctx } = setup();
  const src = path.join(root, 'preview-src.html');
  fs.writeFileSync(src, '<html><head><title>t</title></head><body><p>Hi</p></body></html>');
  const meta = eq.publishVersion(ctx, { file: src, label: 'Variant A' });
  const token = tokenFor(ctx);

  await withServer(ctx, async (base) => {
    let r = await req(base, 'GET', '/versions/' + meta.id + '/preview?project=' + ctx.projectId + '&token=' + token);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    assert.ok(
      r.text.includes('/inject.js?project=' + ctx.projectId + '&token=' + token + '&version=' + meta.id),
      r.text
    );

    r = await req(base, 'GET', '/versions/' + meta.id + '/preview?project=' + ctx.projectId + '&token=' + token + '&gallery=1');
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes('/inject.js'), 'gallery previews rely on the parent gallery overlay');

    r = await req(base, 'GET', '/versions/' + meta.id + '/preview?raw=1&project=' + ctx.projectId + '&token=' + token);
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes('/inject.js'));

    r = await req(base, 'GET', '/versions/deadbeefcafe/preview');
    assert.equal(r.status, 404);

    r = await req(base, 'GET', '/api/projects/' + ctx.projectId + '/versions', undefined, token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.map((v) => v.id), [meta.id]);

    r = await req(base, 'GET', '/gallery?project=' + ctx.projectId + '&token=' + token);
    assert.equal(r.status, 200);
    assert.ok(r.text.includes('Variant A'));
    assert.ok(!r.text.includes('class="logo"'), 'no top bar/logo');
    assert.ok(r.text.includes('class="gallery-ball"'));
    assert.ok(r.text.includes('id="gallery-panel"'));
    assert.ok(r.text.includes('src="/gallery.js"'));
    assert.ok(r.text.includes('src="/inject.js?project=' + ctx.projectId + '&token=' + token + '&gallery=1"'));
    assert.ok(r.text.includes('var TOKEN="' + token + '"'));
    assert.ok(r.text.includes('/?project=' + ctx.projectId + '&token=' + token));
    const galleryJs = await req(base, 'GET', '/gallery.js');
    assert.equal(galleryJs.status, 200);
    assert.ok(galleryJs.text.includes('&gallery=1'));
    assert.ok(galleryJs.text.includes('window.__markitGalleryVersionId = id'));
    assert.ok(galleryJs.text.includes("'&token='"));
    assert.ok(galleryJs.text.includes('encodeURIComponent(TOKEN)'));
    assert.ok(r.text.includes('href="/favicon.svg"'));
    assert.ok(!r.text.includes('compareSelect'));
    assert.ok(!r.text.includes('compareToggle'));
    assert.ok(!r.text.includes('class="fs-btn"'));
    assert.ok(!r.text.includes('requestFullscreen'));
    assert.ok(r.text.includes('class="apply-btn"'));
    assert.ok(r.text.includes('aria-pressed'));
    assert.ok(r.text.includes('var PID='));
    assert.ok(r.text.includes('class="preview-frame"'));
    assert.ok(r.text.includes('class="ver-btn'));
    assert.ok(!r.text.includes('singleSelect'));
    assert.ok(!r.text.includes('prevBtn'));
    assert.ok(!r.text.includes('nextBtn'));

    r = await req(base, 'POST', '/api/projects/' + ctx.projectId + '/queue', {
      note: 'port this',
      url: base + '/versions/' + meta.id + '/preview',
      versionId: meta.id,
      kind: 'apply-version',
      element: fp('#cta'),
    }, token);
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.versionId, meta.id);
    assert.equal(r.json.kind, 'apply-version');

    r = await req(base, 'POST', '/api/projects/' + ctx.projectId + '/queue', {
      note: 'feedback',
      versionId: meta.id,
      element: fp('#fb'),
    }, token);
    assert.equal(r.json.kind, 'edit');
    assert.equal(r.json.versionId, meta.id);
    assert.equal(r.json.action, 'edit');

    r = await req(base, 'POST', '/api/projects/' + ctx.projectId + '/queue', {
      note: 'Delete this element',
      action: 'delete',
      element: fp('#gone'),
    }, token);
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.action, 'delete');
    assert.equal(r.json.note, 'Delete this element');

    r = await req(base, 'POST', '/api/projects/' + ctx.projectId + '/queue', {
      note: 'x',
      action: 'bogus',
      element: fp('#bogus'),
    }, token);
    assert.equal(r.status, 400);

    r = await req(base, 'POST', '/api/projects/' + ctx.projectId + '/queue', {
      note: 'Apply Variant A',
      kind: 'apply-version',
      versionId: meta.id,
    }, token);
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.kind, 'apply-version');
    assert.equal(r.json.element.selector, '');
    const appliedId = r.json.id;
    r = await req(base, 'POST', '/api/projects/' + ctx.projectId + '/queue', {
      note: 'Apply Variant A',
      kind: 'apply-version',
      versionId: meta.id,
    }, token);
    assert.equal(r.json.id, appliedId, 'duplicate active task returns existing task');
  });
  assert.deepEqual(fs.readdirSync(project), [], 'publish/preview wrote nothing into project');
});

test('preview without </body> appends injection tag', async () => {
  const { root, ctx } = setup();
  const src = path.join(root, 'bare.html');
  fs.writeFileSync(src, '<p>bare</p>');
  const meta = eq.publishVersion(ctx, { file: src, label: 'Bare' });
  const token = tokenFor(ctx);
  await withServer(ctx, async (base) => {
    const r = await req(base, 'GET', '/versions/' + meta.id + '/preview?project=' + ctx.projectId + '&token=' + token);
    assert.equal(r.status, 200);
    assert.ok(r.text.startsWith('<p>bare</p>'));
    assert.ok(r.text.includes('/inject.js?project=' + ctx.projectId + '&token=' + token + '&version=' + meta.id));
  });
});

function addToken(p, token) {
  return p + (p.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
}

test('token generated on init, stable across repeated init, preserves origin/drainCmd', () => {
  const { project, stateDir, ctx } = setup();
  const pj = path.join(ctx.projectDir, 'project.json');
  let r = runCli([
    'init', '--project', project, '--state-dir', stateDir,
    '--origin', 'http://localhost:5173', '--drain-cmd', 'echo drain',
  ]);
  assert.equal(r.status, 0, r.stderr);
  let meta = JSON.parse(fs.readFileSync(pj, 'utf8'));
  assert.match(meta.token, /^[0-9a-f]{32}$/);
  const token = meta.token;
  r = runCli(['init', '--project', project, '--state-dir', stateDir]);
  assert.equal(r.status, 0, r.stderr);
  meta = JSON.parse(fs.readFileSync(pj, 'utf8'));
  assert.equal(meta.token, token);
  assert.equal(meta.origin, 'http://localhost:5173');
  assert.equal(meta.drainCmd, 'echo drain');
  delete meta.token;
  fs.writeFileSync(pj, JSON.stringify(meta, null, 2) + '\n');
  r = runCli(['init', '--project', project, '--state-dir', stateDir]);
  assert.equal(r.status, 0, r.stderr);
  meta = JSON.parse(fs.readFileSync(pj, 'utf8'));
  assert.match(meta.token, /^[0-9a-f]{32}$/);
  assert.notEqual(meta.token, token);
  assert.equal(meta.origin, 'http://localhost:5173');
  assert.equal(meta.drainCmd, 'echo drain');
  assert.ok(r.stdout.includes('&token=' + meta.token));
});

test('url command prints tokenized gallery URL and snippet without rotating token', () => {
  const { project, stateDir, ctx } = setup();
  let r = runCli(['init', '--project', project, '--state-dir', stateDir]);
  assert.equal(r.status, 0, r.stderr);
  const pj = path.join(ctx.projectDir, 'project.json');
  const before = JSON.parse(fs.readFileSync(pj, 'utf8')).token;
  r = runCli(['url', '--project', project, '--state-dir', stateDir, '--port', '7444']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('gallery: http://127.0.0.1:7444/gallery?project=' + ctx.projectId + '&token=' + before));
  assert.ok(
    r.stdout.includes(
      'snippet: <script src="http://127.0.0.1:7444/inject.js?project=' + ctx.projectId + '&token=' + before + '"></script>'
    )
  );
  assert.equal(JSON.parse(fs.readFileSync(pj, 'utf8')).token, before);
});

test('token auth required on project routes; query and header accepted', async () => {
  const prevEnv = process.env.EQ_DRAIN_CMD;
  process.env.EQ_DRAIN_CMD = '';
  try {
    const { root, ctx } = setup();
    const src = path.join(root, 'p.html');
    fs.writeFileSync(src, '<html><body><p>x</p></body></html>');
    const version = eq.publishVersion(ctx, { file: src, label: 'V' });
    const token = tokenFor(ctx);
    const q = '/api/projects/' + ctx.projectId + '/queue';
    const versions = '/api/projects/' + ctx.projectId + '/versions';
    const drain = '/api/projects/' + ctx.projectId + '/drain';
    const gallery = '/gallery?project=' + ctx.projectId;
    const inject = '/inject.js?project=' + ctx.projectId;
    const preview = '/versions/' + version.id + '/preview?project=' + ctx.projectId;
    const landing = '/?project=' + ctx.projectId;
    await withServer(ctx, async (base) => {
      const getRoutes = [q, versions, gallery, inject, preview, landing];
      for (const p of getRoutes) {
        let r = await req(base, 'GET', p);
        assert.equal(r.status, 403, 'missing token: ' + p);
        assert.match(r.text, /missing token/);
        r = await req(base, 'GET', addToken(p, 'wrong'));
        assert.equal(r.status, 403, 'wrong token: ' + p);
        assert.match(r.text, /invalid token/);
        r = await req(base, 'GET', addToken(p, token));
        assert.equal(r.status, 200, 'query token: ' + p);
        r = await req(base, 'GET', p, undefined, token);
        assert.equal(r.status, 200, 'header token: ' + p);
      }

      let r = await req(base, 'POST', drain);
      assert.equal(r.status, 403);
      assert.match(r.text, /missing token/);
      r = await req(base, 'POST', addToken(drain, 'wrong'));
      assert.equal(r.status, 403);
      assert.match(r.text, /invalid token/);
      r = await req(base, 'POST', addToken(drain, token));
      assert.equal(r.status, 403);
      assert.match(r.text, /X-EQ-Drain/);
      r = await req(base, 'POST', addToken(drain, token), undefined, undefined);
      assert.equal(r.status, 403);
      const withDrainHeader = await fetch(base + addToken(drain, token), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-EQ-Drain': 'start' },
        body: '{}',
      });
      assert.equal(withDrainHeader.status, 409);
      const d = await withDrainHeader.json();
      assert.ok(d.prompt);
    });
  } finally {
    if (prevEnv === undefined) delete process.env.EQ_DRAIN_CMD;
    else process.env.EQ_DRAIN_CMD = prevEnv;
  }
});

test('CORS: API and inject.js keep wildcard; HTML pages have none', async () => {
  const { root, ctx } = setup();
  const src = path.join(root, 'c.html');
  fs.writeFileSync(src, '<html><body><p>c</p></body></html>');
  const version = eq.publishVersion(ctx, { file: src, label: 'C' });
  const token = tokenFor(ctx);
  await withServer(ctx, async (base) => {
    const pre = await fetch(base + '/api/projects/' + ctx.projectId + '/queue', { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), '*');
    assert.match(pre.headers.get('access-control-allow-headers'), /X-EQ-Token/);
    assert.match(pre.headers.get('access-control-allow-headers'), /X-EQ-Drain/);

    for (const p of [
      '/api/projects/' + ctx.projectId + '/queue',
      '/inject.js?project=' + ctx.projectId + '&token=' + token,
    ]) {
      const r = await req(base, 'GET', p, undefined, token);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('access-control-allow-origin'), '*', p);
    }
    for (const p of [
      '/',
      '/?project=' + ctx.projectId + '&token=' + token,
      '/gallery?project=' + ctx.projectId + '&token=' + token,
      '/versions/' + version.id + '/preview?project=' + ctx.projectId + '&token=' + token,
    ]) {
      const r = await req(base, 'GET', p);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('access-control-allow-origin'), null, p);
    }
  });
});

test('task actions text and duplicate: validation, value, dedup, CLI drain, HTTP round-trip', async () => {
  const { project, stateDir, ctx } = setup();
  assert.throws(() => eq.createTask(ctx, { note: 't', action: 'text', element: fp('#t') }), /value required/);
  assert.throws(() => eq.createTask(ctx, { note: 't', action: 'text', value: 123, element: fp('#t') }), /value required/);
  assert.throws(
    () => eq.createTask(ctx, { note: 't', action: 'text', value: 'x'.repeat(5001), element: fp('#t') }),
    /5000/
  );
  const t1 = eq.createTask(ctx, { note: 'Change text to "Hello"', action: 'text', value: 'Hello', element: fp('#t') });
  assert.equal(t1.action, 'text');
  assert.equal(t1.value, 'Hello');
  const t1b = eq.createTask(ctx, { note: 'Change text to "Hello"', action: 'text', value: 'Hello', element: fp('#t') });
  assert.equal(t1b.id, t1.id, 'same text dedups');
  const t2 = eq.createTask(ctx, { note: 'Change text to "Hello"', action: 'text', value: 'World', element: fp('#t') });
  assert.notEqual(t2.id, t1.id, 'different text does not dedup');
  const dup = eq.createTask(ctx, { note: 'Duplicate this element', action: 'duplicate', element: fp('#d') });
  assert.equal(dup.action, 'duplicate');
  assert.equal(dup.value, null);
  const del = eq.createTask(ctx, { note: 'Delete this element', action: 'delete', element: fp('#x') });
  assert.equal(del.value, null);

  const base = ['--project', project, '--state-dir', stateDir];
  let r = runCli(['list', ...base]);
  assert.match(r.stdout, /\btext\b/);
  assert.match(r.stdout, /\bduplicate\b/);
  r = runCli(['drain', ...base]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\[edit text\]/);
  assert.match(r.stdout, /New text: Hello/);
  assert.match(r.stdout, /New text: World/);
  assert.match(r.stdout, /\[edit duplicate\]/);
  assert.match(r.stdout, /\[edit delete\]/);

  const token = tokenFor(ctx);
  await withServer(ctx, async (srv) => {
    const q = '/api/projects/' + ctx.projectId + '/queue';
    let res = await req(
      srv,
      'POST',
      q,
      { note: 'Change text to "Bye"', action: 'text', value: 'Bye', element: fp('#h') },
      token
    );
    assert.equal(res.status, 201, res.text);
    assert.equal(res.json.value, 'Bye');
    const got = await req(srv, 'GET', q, undefined, token);
    assert.equal(got.json.find((t) => t.id === res.json.id).value, 'Bye');
    const bad = await req(
      srv,
      'POST',
      q,
      { note: 'Change text to "x"', action: 'text', element: fp('#h') },
      token
    );
    assert.equal(bad.status, 400);
  });
});

test('multi-project bridge: registry, routing, token isolation, lazy rescan, root index', async () => {
  const root = tmpRoot();
  const stateDir = path.join(root, 'state');
  const pA = path.join(root, 'a');
  const pB = path.join(root, 'b');
  const pC = path.join(root, 'c');
  fs.mkdirSync(pA);
  fs.mkdirSync(pB);
  let r = runCli(['init', '--project', pA, '--state-dir', stateDir]);
  assert.equal(r.status, 0, r.stderr);
  r = runCli(['init', '--project', pB, '--state-dir', stateDir]);
  assert.equal(r.status, 0, r.stderr);
  const ctxA = eq.createContext(pA, stateDir);
  const ctxB = eq.createContext(pB, stateDir);
  const tokenA = tokenFor(ctxA);
  const tokenB = tokenFor(ctxB);
  assert.notEqual(tokenA, tokenB);

  const server = eq.createBridge({ all: true, stateDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  try {
    let idx = await req(base, 'GET', '/');
    assert.equal(idx.status, 200);
    assert.equal(idx.headers.get('access-control-allow-origin'), null);
    assert.ok(idx.text.includes(pA));
    assert.ok(idx.text.includes(pB));
    assert.ok(idx.text.includes('/gallery?project=' + ctxA.projectId + '&token=' + tokenA));
    assert.ok(idx.text.includes('/gallery?project=' + ctxB.projectId + '&token=' + tokenB));

    const qA = '/api/projects/' + ctxA.projectId + '/queue';
    const qB = '/api/projects/' + ctxB.projectId + '/queue';
    let res = await req(base, 'GET', qA, undefined, tokenA);
    assert.equal(res.status, 200);
    res = await req(base, 'GET', qB, undefined, tokenB);
    assert.equal(res.status, 200);
    res = await req(base, 'GET', qB, undefined, tokenA);
    assert.equal(res.status, 403);
    assert.match(res.text, /invalid token/);
    res = await req(base, 'GET', qA, undefined, tokenB);
    assert.equal(res.status, 403);

    res = await req(base, 'POST', qA, { note: 'a task', element: fp('#a') }, tokenA);
    assert.equal(res.status, 201, res.text);
    res = await req(base, 'GET', qA, undefined, tokenA);
    assert.equal(res.json.length, 1);
    res = await req(base, 'GET', qB, undefined, tokenB);
    assert.equal(res.json.length, 0);

    res = await req(base, 'GET', '/gallery?project=' + ctxA.projectId + '&token=' + tokenB);
    assert.equal(res.status, 403);
    res = await req(base, 'GET', '/gallery?project=' + ctxA.projectId + '&token=' + tokenA);
    assert.equal(res.status, 200);

    fs.mkdirSync(pC);
    r = runCli(['init', '--project', pC, '--state-dir', stateDir]);
    assert.equal(r.status, 0, r.stderr);
    const ctxC = eq.createContext(pC, stateDir);
    const tokenC = tokenFor(ctxC);
    const qC = '/api/projects/' + ctxC.projectId + '/queue';
    res = await req(base, 'GET', qC, undefined, tokenC);
    assert.equal(res.status, 200);
    res = await req(base, 'GET', qC, undefined, tokenA);
    assert.equal(res.status, 403);
    idx = await req(base, 'GET', '/');
    assert.ok(idx.text.includes('/gallery?project=' + ctxC.projectId + '&token=' + tokenC));
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('serve requires exactly one of --project or --all', () => {
  const { project, stateDir } = setup();
  let r = runCli(['serve', '--state-dir', stateDir]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /exactly one/);
  r = runCli(['serve', '--project', project, '--all', '--state-dir', stateDir]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /exactly one/);
});

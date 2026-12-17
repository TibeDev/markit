'use strict';
const fs = require('node:fs');
const path = require('node:path');

const WEB_DIR = __dirname;

function asset(name) {
  return fs.readFileSync(path.join(WEB_DIR, name), 'utf8');
}

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fill(template, vars) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : match
  );
}

const BRAND_HEAD =
  '<link rel="icon" href="/favicon.svg" type="image/svg+xml">' +
  '<link rel="icon" href="/favicon.ico" sizes="any">' +
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png">' +
  '<meta name="theme-color" content="#f5f5f7" media="(prefers-color-scheme: light)">' +
  '<meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">';

const BRAND_LOGO =
  '<picture class="brand"><source media="(prefers-color-scheme: dark)" srcset="/logo-amber.svg">' +
  '<img class="logo" src="/logo.svg" alt="Markit" width="208" height="64"></picture>';

const VERSION_ICON =
  '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 2 7l10 5 10-5Z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>';
const APPLY_ICON =
  '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5M12 15V3"/></svg>';
const CLOSE_ICON =
  '<svg class="ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

function pageStyle(pageCss) {
  return asset('theme.css') + '\n' + asset('base.css') + '\n' + asset(pageCss);
}

function renderLanding({ projectPath, projectId, port, versions, token }) {
  const snippet =
    '<script src="http://127.0.0.1:' + port + '/inject.js?project=' + projectId + '&token=' + token + '"></script>';
  const versionList = versions.length
    ? '<ul class="versions">' +
      versions
        .map(
          (v) =>
            '<li><span>' +
            esc(v.label) +
            '</span><small>' +
            esc(v.id) +
            ' · ' +
            esc(v.createdAt) +
            '</small></li>'
        )
        .join('') +
      '</ul>'
    : '<p class="versions-empty">No versions published yet. Run <code>eq publish</code> to add one.</p>';
  return fill(asset('landing.html'), {
    BRAND_HEAD,
    BRAND_LOGO,
    STYLE: pageStyle('landing.css'),
    PROJECT_PATH: esc(projectPath),
    PROJECT_ID: esc(projectId),
    TOKEN: esc(token),
    SNIPPET: esc(snippet),
    VERSION_LIST: versionList,
  });
}

function galleryPanel(projectPath, projectId, token, versions) {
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
  const activeV = versions.length ? versions[versions.length - 1] : null;
  const activeId = activeV ? activeV.id : null;
  const buttonFor = (v, active) =>
    '<button type="button" class="ver-btn' +
    (active ? ' active' : '') +
    '" aria-pressed="' +
    (active ? 'true' : 'false') +
    '" data-id="' +
    esc(v.id) +
    '">' +
    VERSION_ICON +
    esc(v.label) +
    '</button>';
  const groupButtons = groups
    .map((g, gi) => {
      const heading = g.section || (hasSections ? 'Other' : '');
      const btns = g.items.map(({ v }) => buttonFor(v, v.id === activeId)).join(' ');
      return (
        '<div class="ver-group"' + (heading ? ' aria-labelledby="ver-group-' + gi + '"' : '') + '>' +
        (heading ? '<h2 id="ver-group-' + gi + '">' + esc(heading) + '</h2>' : '') +
        '<div class="ver-buttons">' + btns + '</div></div>'
      );
    })
    .join('');
  const emptyMsg = versions.length
    ? ''
    : '<p class="gp-empty">No versions published yet. Run <code>eq publish</code> to add one.</p>';
  const hasSizes = !!(activeV && Array.isArray(activeV.sizes) && activeV.sizes.length);
  return (
    '<aside class="gallery-panel" id="gallery-panel" role="dialog" aria-modal="false" aria-labelledby="gallery-title" hidden>' +
    '<div class="gp-head"><strong id="gallery-title">Versions</strong>' +
    '<button type="button" class="gp-close" id="gp-close" title="Close panel" aria-label="Close panel">' + CLOSE_ICON + '</button></div>' +
    (emptyMsg || groupButtons) +
    '<div class="gp-size" id="gp-size"' + (hasSizes ? '' : ' hidden') + '><h2>Size</h2>' +
    '<div class="size-buttons" role="group" aria-label="Preview size"' + (hasSizes ? '' : ' hidden') + '></div></div>' +
    '<div class="gp-actions">' +
    '<button type="button" class="apply-btn" title="Apply this version to project" aria-label="Apply this version to project">' + APPLY_ICON + '<span>Apply</span></button>' +
    '<span class="apply-msg" role="status"></span></div>' +
    '<p class="gp-meta">Project: <code>' + esc(projectPath) + '</code> · <a href="/?project=' + encodeURIComponent(projectId) + '&token=' + encodeURIComponent(token) + '">bridge landing</a></p>' +
    '</aside>'
  );
}

function renderGallery({ projectPath, projectId, versions, token }) {
  const data = JSON.stringify(
    versions.map((v) => ({
      id: v.id,
      label: v.label,
      section: v.section || null,
      sizes: v && Array.isArray(v.sizes) ? v.sizes : [],
    }))
  ).replace(/</g, '\\u003c');
  return fill(asset('gallery.html'), {
    BRAND_HEAD,
    STYLE: pageStyle('gallery.css'),
    BALL_ICON: VERSION_ICON,
    PANEL: galleryPanel(projectPath, projectId, token, versions),
    DATA: data,
    PID: JSON.stringify(projectId),
    TOKEN: JSON.stringify(token || ''),
    OVERLAY_SCRIPT:
      '<script src="/inject.js?project=' +
      encodeURIComponent(projectId) +
      '&token=' +
      encodeURIComponent(token || '') +
      '&gallery=1"></script>',
  });
}

function renderIndex({ port, projects }) {
  const list = projects.length
    ? '<ul class="versions">' +
      projects
        .map(
          (p) =>
            '<li><span><code>' +
            esc(p.projectPath) +
            '</code></span><small>' +
            esc(p.projectId) +
            ' · <a href="/gallery?project=' +
            encodeURIComponent(p.projectId) +
            '&token=' +
            encodeURIComponent(p.token) +
            '">Versions gallery</a></small></li>'
        )
        .join('') +
      '</ul>'
    : '<p class="versions-empty">No projects initialized yet. Run <code>eq init</code> to add one.</p>';
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>markit bridge</title>' +
    BRAND_HEAD +
    '<style>' +
    pageStyle('landing.css') +
    '</style></head><body><main class="page">' +
    BRAND_LOGO +
    '<h1>markit bridge</h1><p class="lead">Local bridge serving initialized projects on port ' +
    esc(port) +
    '.</p><h2>Projects</h2>' +
    list +
    '</main></body></html>'
  );
}

function injectOverlayAssets(source) {
  return source
    .replace('/*__THEME_CSS__*/', asset('theme.css'))
    .replace('/*__OVERLAY_CSS__*/', asset('overlay.css'));
}

module.exports = {
  BRAND_HEAD,
  renderLanding,
  renderGallery,
  renderIndex,
  injectOverlayAssets,
};

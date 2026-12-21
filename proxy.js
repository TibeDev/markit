'use strict';
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const zlib = require('node:zlib');
const { URL } = require('node:url');

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function stripConnectionHeaders(headers) {
  const drop = new Set(HOP_BY_HOP);
  const connection = headers.connection;
  if (typeof connection === 'string') {
    for (const token of connection.split(',')) {
      const name = token.trim().toLowerCase();
      if (name) drop.add(name);
    }
  }
  return drop;
}

function requestHeaders(req, upstream) {
  const drop = stripConnectionHeaders(req.headers);
  const out = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (drop.has(key.toLowerCase())) continue;
    if (key.toLowerCase() === 'host') continue;
    out[key] = value;
  }
  out.host = upstream.host;
  return out;
}

function addOriginToCsp(csp, origin) {
  const parts = String(csp)
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  let hasScript = false;
  let hasConnect = false;
  const updated = parts.map((part) => {
    const tokens = part.split(/\s+/);
    const name = (tokens[0] || '').toLowerCase();
    if (name === 'script-src') {
      hasScript = true;
      if (!tokens.includes(origin)) tokens.push(origin);
      return tokens.join(' ');
    }
    if (name === 'connect-src') {
      hasConnect = true;
      if (!tokens.includes(origin)) tokens.push(origin);
      return tokens.join(' ');
    }
    return part;
  });
  if (!hasScript) updated.push('script-src ' + origin);
  if (!hasConnect) updated.push('connect-src ' + origin);
  return updated.join('; ');
}

function decompressBody(buffer, encoding, callback) {
  const enc = String(encoding || '').trim().toLowerCase();
  if (!enc || enc === 'identity') return callback(null, buffer);
  const done = (err, out) => callback(err, out);
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzip(buffer, done);
  if (enc === 'deflate') {
    return zlib.inflate(buffer, (err, out) => {
      if (!err) return callback(null, out);
      zlib.inflateRaw(buffer, done);
    });
  }
  if (enc === 'br') return zlib.brotliDecompress(buffer, done);
  return callback(new Error('unsupported content-encoding: ' + enc));
}

function escapeHtml(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function createProxyServer(opts) {
  if (!opts || typeof opts !== 'object') throw new Error('createProxyServer requires an options object');
  const upstreamRaw = opts.upstream || opts.target || opts.upstreamUrl || opts.upstreamOrigin;
  if (typeof upstreamRaw !== 'string' || !upstreamRaw.trim()) {
    throw new Error('createProxyServer requires an upstream URL');
  }
  let upstream;
  try {
    upstream = new URL(upstreamRaw);
  } catch {
    throw new Error('upstream must be a valid http(s) URL');
  }
  if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') {
    throw new Error('upstream must be an http(s) URL');
  }
  if (!upstream.hostname) throw new Error('upstream must include a hostname');

  let bridgeOrigin;
  if (typeof opts.bridgeOrigin === 'string' && opts.bridgeOrigin) {
    try {
      bridgeOrigin = new URL(opts.bridgeOrigin).origin;
    } catch {
      throw new Error('bridgeOrigin must be a valid URL');
    }
  } else {
    const bridgePort =
      typeof opts.bridgePort === 'number' && Number.isInteger(opts.bridgePort) ? opts.bridgePort : 7331;
    bridgeOrigin = 'http://127.0.0.1:' + bridgePort;
  }

  const projectId = typeof opts.projectId === 'string' ? opts.projectId : '';
  const token = typeof opts.token === 'string' ? opts.token : '';
  const injectUrl =
    bridgeOrigin +
    '/inject.js?project=' +
    encodeURIComponent(projectId) +
    '&token=' +
    encodeURIComponent(token);
  const maxHtmlBytes =
    typeof opts.maxHtmlBytes === 'number' && Number.isFinite(opts.maxHtmlBytes) && opts.maxHtmlBytes > 0
      ? opts.maxHtmlBytes
      : 5 * 1024 * 1024;
  const transport = upstream.protocol === 'https:' ? https : http;
  const upgradeSockets = new Set();

  function proxyOriginFor(req, server) {
    const host = req.headers.host;
    if (typeof host === 'string' && host) return 'http://' + host;
    let port = 7340;
    try {
      const address = server.address();
      if (address && address.port) port = address.port;
    } catch {}
    return 'http://127.0.0.1:' + port;
  }

  function rewriteLocation(value, req, server) {
    if (typeof value !== 'string') return value;
    try {
      const resolved = new URL(value, upstream.origin);
      if (resolved.origin !== upstream.origin) return value;
      const proxyOrigin = new URL(proxyOriginFor(req, server)).origin;
      return proxyOrigin + resolved.pathname + resolved.search + resolved.hash;
    } catch {
      return value;
    }
  }

  function responseHeaders(upstreamRes, req, server, options) {
    const o = options || {};
    const drop = stripConnectionHeaders(upstreamRes.headers);
    const out = {};
    for (const [key, value] of Object.entries(upstreamRes.headers)) {
      const lower = key.toLowerCase();
      if (drop.has(lower)) continue;
      if (o.stripLengthEncoding && (lower === 'content-length' || lower === 'content-encoding')) continue;
      if (lower === 'location') {
        out[key] = Array.isArray(value) ? value.map((v) => rewriteLocation(v, req, server)) : rewriteLocation(value, req, server);
        continue;
      }
      if (lower === 'content-security-policy' && o.cspOrigin) {
        out[key] = Array.isArray(value)
          ? value.map((v) => addOriginToCsp(v, o.cspOrigin))
          : addOriginToCsp(value, o.cspOrigin);
        continue;
      }
      out[key] = value;
    }
    return out;
  }

  function send502(res, err) {
    if (res.headersSent) {
      try {
        res.destroy();
      } catch {}
      return;
    }
    const detail = err && err.message ? err.message : 'upstream unreachable';
    try {
      res.writeHead(502, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Markit proxy: upstream unavailable</title></head>' +
          '<body><h1>502 Bad Gateway</h1><p>Markit proxy could not reach the dev server at <code>' +
          escapeHtml(upstream.origin) +
          '</code>.</p><p>' +
          escapeHtml(detail) +
          '</p></body></html>'
      );
    } catch {
      try {
        res.destroy();
      } catch {}
    }
  }

  function handleHtmlResponse(req, res, upstreamRes, server) {
    let mode = 'buffer';
    let chunks = [];
    let total = 0;
    const status = upstreamRes.statusCode || 502;

    const writeRawHeaders = () => {
      res.writeHead(status, responseHeaders(upstreamRes, req, server));
    };

    upstreamRes.on('data', (chunk) => {
      if (mode === 'passthrough') {
        try {
          res.write(chunk);
        } catch {}
        return;
      }
      total += chunk.length;
      chunks.push(chunk);
      if (total > maxHtmlBytes) {
        mode = 'passthrough';
        try {
          writeRawHeaders();
          for (const buffered of chunks) res.write(buffered);
        } catch {}
        chunks = [];
      }
    });

    upstreamRes.on('end', () => {
      if (mode === 'passthrough') {
        try {
          res.end();
        } catch {}
        return;
      }
      const raw = Buffer.concat(chunks);
      const encoding = upstreamRes.headers['content-encoding'];
      decompressBody(raw, encoding, (err, body) => {
        if (res.destroyed || res.writableEnded) return;
        if (err) {
          try {
            writeRawHeaders();
            res.end(raw);
          } catch {
            try {
              res.destroy();
            } catch {}
          }
          return;
        }
        let html = body.toString('utf8');
        const alreadyInjected = /<script\b[^>]*\bsrc\s*=\s*["'][^"']*\/inject\.js/i.test(html);
        if (!alreadyInjected) {
          const tag = '<script src="' + injectUrl + '"></script>';
          if (/<\/body\s*>/i.test(html)) html = html.replace(/<\/body\s*>/i, tag + '</body>');
          else html += tag;
        }
        const out = Buffer.from(html, 'utf8');
        const headers = responseHeaders(upstreamRes, req, server, {
          stripLengthEncoding: true,
          cspOrigin: bridgeOrigin,
        });
        if (!headers['content-type'] && !headers['Content-Type']) {
          headers['content-type'] = 'text/html; charset=utf-8';
        }
        try {
          res.writeHead(status, headers);
          res.end(out);
        } catch {
          try {
            res.destroy();
          } catch {}
        }
      });
    });

    upstreamRes.on('error', () => {
      if (mode === 'passthrough') {
        try {
          res.destroy();
        } catch {}
        return;
      }
      if (!res.headersSent) {
        try {
          writeRawHeaders();
          res.end(Buffer.concat(chunks));
        } catch {
          try {
            res.destroy();
          } catch {}
        }
      } else {
        try {
          res.destroy();
        } catch {}
      }
    });
  }

  const server = http.createServer((req, res) => {
    let upstreamReq;
    try {
      upstreamReq = transport.request(
        {
          protocol: upstream.protocol,
          hostname: upstream.hostname,
          port: upstream.port || undefined,
          method: req.method,
          path: req.url || '/',
          headers: requestHeaders(req, upstream),
        },
        (upstreamRes) => {
          const contentType = String(upstreamRes.headers['content-type'] || '');
          if (/^text\/html\b/i.test(contentType)) {
            handleHtmlResponse(req, res, upstreamRes, server);
            return;
          }
          try {
            res.writeHead(upstreamRes.statusCode || 502, responseHeaders(upstreamRes, req, server));
          } catch (err) {
            send502(res, err);
            return;
          }
          upstreamRes.on('error', () => {
            try {
              res.destroy();
            } catch {}
          });
          upstreamRes.pipe(res);
        }
      );
    } catch (err) {
      send502(res, err);
      return;
    }
    upstreamReq.on('error', (err) => send502(res, err));
    req.on('error', () => {
      try {
        upstreamReq.destroy();
      } catch {}
    });
    req.pipe(upstreamReq);
  });

  server.on('upgrade', (req, clientSocket, head) => {
    const port = upstream.port ? Number(upstream.port) : upstream.protocol === 'https:' ? 443 : 80;
    let upstreamSocket;
    const onError = () => {
      try {
        clientSocket.destroy();
      } catch {}
      try {
        if (upstreamSocket) upstreamSocket.destroy();
      } catch {}
    };
    try {
      if (upstream.protocol === 'https:') {
        upstreamSocket = tls.connect(
          { host: upstream.hostname, port, servername: upstream.hostname },
          onConnect
        );
      } else {
        upstreamSocket = net.connect({ host: upstream.hostname, port }, onConnect);
      }
    } catch {
      onError();
      return;
    }
    function onConnect() {
      let raw =
        (req.method || 'GET') + ' ' + (req.url || '/') + ' HTTP/' + (req.httpVersion || '1.1') + '\r\n';
      const headers = { ...req.headers };
      headers.host = upstream.host;
      for (const [key, value] of Object.entries(headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) raw += key + ': ' + item + '\r\n';
        } else {
          raw += key + ': ' + value + '\r\n';
        }
      }
      raw += '\r\n';
      try {
        upstreamSocket.write(raw);
        if (head && head.length) upstreamSocket.write(head);
      } catch {
        onError();
        return;
      }
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    }
    upgradeSockets.add(clientSocket);
    upgradeSockets.add(upstreamSocket);
    clientSocket.on('close', () => {
      upgradeSockets.delete(clientSocket);
      if (upstreamSocket) {
        upgradeSockets.delete(upstreamSocket);
        try {
          upstreamSocket.destroy();
        } catch {}
      }
    });
    clientSocket.on('error', onError);
    upstreamSocket.on('error', onError);
    upstreamSocket.on('close', () => {
      upgradeSockets.delete(upstreamSocket);
      try {
        clientSocket.destroy();
      } catch {}
    });
  });

  server.on('close', () => {
    for (const socket of upgradeSockets) {
      try {
        socket.destroy();
      } catch {}
    }
    upgradeSockets.clear();
  });

  const closeServerSockets = server.close.bind(server);
  server.close = function (callback) {
    for (const socket of upgradeSockets) {
      try {
        socket.destroy();
      } catch {}
    }
    upgradeSockets.clear();
    return closeServerSockets(callback);
  };

  return server;
}

module.exports = createProxyServer;
module.exports.createProxyServer = createProxyServer;

#!/usr/bin/env node
/**
 * Zero-dependency static development server for NexusOps.
 *
 *   npm run dev            -> http://localhost:4173
 *   PORT=5000 npm run dev  -> custom port
 *
 * Serves only allowlisted file types, sets conservative security headers and
 * refuses path traversal. The production build is the same static folder.
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin'
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

const server = createServer((req, res) => {
  const started = process.hrtime.bigint();
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, `http://${req.headers.host}`).pathname);
  } catch {
    return send(res, 400, 'Bad request');
  }

  if (pathname === '/health') {
    return send(res, 200, JSON.stringify({ status: 'ok', service: 'nexusops-web', time: new Date().toISOString() }), {
      'Content-Type': 'application/json; charset=utf-8'
    });
  }

  if (pathname.endsWith('/')) pathname += 'index.html';

  // Friendly route aliases for the static multi-page entry points.
  const aliases = {
    '/login': '/login.html',
    '/register': '/register.html',
    '/forgot-password': '/forgot-password.html',
    '/reset-password': '/reset-password.html',
    '/app': '/app.html',
    '/dashboard': '/app.html'
  };
  if (aliases[pathname]) pathname = aliases[pathname];

  // Public surface: the HTML entry points and runtime assets only. Repository
  // files (package.json, scripts/, supabase/, tests/, docs/, dotfiles) must not
  // be downloadable from a preview server.
  const publicPages = new Set([
    '/index.html', '/app.html', '/login.html', '/register.html',
    '/forgot-password.html', '/reset-password.html'
  ]);
  const publicAsset = ['/js/', '/css/', '/assets/'].some((prefix) => pathname.startsWith(prefix));
  if (!publicPages.has(pathname) && !publicAsset) {
    return send(res, 404, '<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font-family:system-ui;padding:48px"><h1>404</h1><p>That page does not exist.</p><p><a href="/">Return to NexusOps</a></p></body>', {
      'Content-Type': 'text/html; charset=utf-8'
    });
  }

  // Resolve inside ROOT only.
  const candidate = resolve(join(ROOT, normalize(pathname)));
  if (candidate !== ROOT && !candidate.startsWith(ROOT + sep)) {
    return send(res, 403, 'Forbidden');
  }

  const filePath = existsSync(candidate) && statSync(candidate).isFile() ? candidate : null;

  if (!filePath) {
    return send(res, 404, '<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font-family:system-ui;padding:48px"><h1>404</h1><p>That page does not exist.</p><p><a href="/">Return to NexusOps</a></p></body>', {
      'Content-Type': 'text/html; charset=utf-8'
    });
  }

  const ext = extname(filePath).toLowerCase();
  if (!MIME[ext]) return send(res, 403, 'File type not served');

  const cache = ext === '.html'
    ? 'no-store'
    : filePath.includes(`${sep}vendor${sep}`)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': MIME[ext],
    'Cache-Control': cache
  });
  createReadStream(filePath)
    .on('error', () => send(res, 500, 'Read error'))
    .pipe(res);

  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  if (process.env.NEXUSOPS_QUIET !== '1' && !pathname.match(/\.(css|js|mjs|svg|png|woff2)$/)) {
    console.log(`${String(res.statusCode)} ${req.method} ${pathname} ${ms.toFixed(1)}ms`);
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error('');
    console.error(`  Could not start: port ${PORT} on ${HOST} is already in use.`);
    console.error('');
    console.error('  Something else is already serving that port. Either:');
    console.error(`    1. Use a different port:      $env:PORT=${PORT + 1}; npm run dev`);
    console.error('    2. Find and stop the process holding the port (PowerShell):');
    console.error(`       Get-NetTCPConnection -LocalPort ${PORT} -State Listen |`);
    console.error('         Select-Object -ExpandProperty OwningProcess |');
    console.error('         ForEach-Object { Get-Process -Id $_ }');
    console.error('');
  } else if (error.code === 'EACCES') {
    console.error(`  Could not start: permission denied binding ${HOST}:${PORT}. Try a port above 1024.`);
  } else {
    console.error('  Dev server failed to start:', error.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  NexusOps dev server');
  console.log(`  Local:   http://${HOST}:${PORT}/`);
  console.log(`  App:     http://${HOST}:${PORT}/app.html`);
  console.log(`  Health:  http://${HOST}:${PORT}/health`);
  console.log('');
  console.log('  Press Ctrl+C to stop.');
  console.log('');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}

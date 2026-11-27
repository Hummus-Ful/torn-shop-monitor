// Tiny static file server for the dev preview (dev/preview.html). No packages.
// Listens on 127.0.0.1 only and serves files from the project folder, nothing outside it.
// Usage: node scripts/serve.mjs   (PORT env var to change the port, default 5178)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, sep, extname } from 'node:path';

const root = normalize(join(dirname(fileURLToPath(import.meta.url)), '..'));
const port = Number(process.env.PORT) || 5178;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};
const ALLOWED_TOP = ['dev', 'dist', 'src', 'test'];

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (req.method !== 'GET') return send(res, 405, 'Method not allowed');
    if (path === '/') return redirect(res, '/dev/preview.html');
    const file = normalize(join(root, path));
    const rel = file.slice(root.length + 1);
    if (!file.startsWith(root + sep) || !ALLOWED_TOP.includes(rel.split(sep)[0])) return send(res, 404, 'Not found');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    send(res, 404, 'Not found');
  }
}).listen(port, '127.0.0.1', () => {
  console.log('Preview: http://127.0.0.1:' + port + '/dev/preview.html');
});

function send(res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function redirect(res, to) {
  res.writeHead(302, { Location: to });
  res.end();
}

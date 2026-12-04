const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8080;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.js': 'application/javascript; charset=UTF-8',
  '.mjs': 'application/javascript; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.onnx': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.gs': 'text/plain; charset=UTF-8',
};

const server = http.createServer((req, res) => {
  const rawParts = (req.url || '/').split('?');
  const urlPath = rawParts[0];
  const querySuffix = rawParts.length > 1 ? `?${rawParts.slice(1).join('?')}` : '';

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(urlPath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=UTF-8' });
    res.end('400 Bad Request');
    return;
  }

  // Ensure /mcr redirects to /mcr/ so relative assets inside public/mcr/ resolve properly
  if (decodedPath === '/mcr') {
    res.writeHead(302, { Location: `/mcr/${querySuffix}` });
    res.end();
    return;
  }

  let normalizedPath = path.posix.normalize(decodedPath.replace(/\\/g, '/'));
  if (!normalizedPath.startsWith('/')) normalizedPath = `/${normalizedPath}`;
  normalizedPath = normalizedPath.replace(/^(\/\.\.)+/, '') || '/';

  if (normalizedPath === '/' || normalizedPath === '') {
    normalizedPath = '/index.html';
  } else if (normalizedPath === '/monitor') {
    normalizedPath = '/monitor.html';
  } else if (normalizedPath === '/data-management') {
    normalizedPath = '/data-management.html';
  } else if (normalizedPath === '/admin') {
    normalizedPath = '/admin.html';
  } else if (normalizedPath === '/login') {
    normalizedPath = '/login.html';
  } else if (normalizedPath === '/superadmin') {
    normalizedPath = '/superadmin.html';
  } else if (normalizedPath === '/sheets-sync') {
    normalizedPath = '/sheets-sync.html';
  } else if (normalizedPath === '/mcr/') {
    normalizedPath = '/mcr/index.html';
  } else if (normalizedPath === '/mcr/operator') {
    normalizedPath = '/mcr/operator.html';
  } else if (normalizedPath === '/mcr/host') {
    normalizedPath = '/mcr/host.html';
  }

  let filePath = path.resolve(PUBLIC_DIR, `.${normalizedPath}`);
  const resolvedPublic = path.resolve(PUBLIC_DIR);
  if (filePath !== resolvedPublic && !filePath.startsWith(resolvedPublic + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=UTF-8' });
    res.end('403 Forbidden');
    return;
  }

  if (!path.extname(filePath) && !fs.existsSync(filePath)) {
    if (fs.existsSync(filePath + '.html')) {
      filePath = filePath + '.html';
    }
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=UTF-8' });
      res.end('404 Not Found: ' + urlPath);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
  });
});

server.listen(PORT, () => {
  console.log(`ORBIZ Unified Hub (ORCA + MCR) is running on port ${PORT}`);
  console.log(`Portal Launcher:   http://localhost:${PORT}/`);
  console.log(`- AI Monitor:      http://localhost:${PORT}/monitor`);
  console.log(`- Management Data: http://localhost:${PORT}/data-management`);
  console.log(`- Admin Panel:     http://localhost:${PORT}/admin`);
  console.log(`- Login:           http://localhost:${PORT}/login`);
  console.log(`- Superadmin:      http://localhost:${PORT}/superadmin`);
  console.log(`- Sheet Sync:      http://localhost:${PORT}/sheets-sync`);
  console.log(`- MCR Display:     http://localhost:${PORT}/mcr/`);
  console.log(`- MCR Operator:    http://localhost:${PORT}/mcr/operator`);
  console.log(`- MCR Host:        http://localhost:${PORT}/mcr/host`);
});


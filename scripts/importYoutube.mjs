#!/usr/bin/env node
/**
 * Outil PC en 1 commande :
 * Télécharge une vidéo YouTube Synthesia (MP4 <= 720p via yt-dlp portable),
 * extrait les notes avec notre scanner optique dans Chrome headless,
 * sauvegarde le fichier .mid dans public/songs/ et met à jour public/songs/catalog.json.
 *
 * Usage :
 *   npm run import-youtube -- "https://www.youtube.com/watch?v=..."
 *   npm run import-youtube -- "https://www.youtube.com/watch?v=..." --title "Mariage d'Amour" --push
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = process.cwd();
const CACHE_DIR = path.join(ROOT, '.cache');
const SONGS_DIR = path.join(ROOT, 'public', 'songs');
const CATALOG_PATH = path.join(SONGS_DIR, 'catalog.json');
const DIST_DIR = path.join(ROOT, 'dist');

const YT_DLP_EXE = path.join(CACHE_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const YT_DLP_URL =
  process.platform === 'win32'
    ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
    : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

function parseArgs(argv) {
  let url = '';
  let customTitle = '';
  let push = false;
  let scanY = 0.68;
  let threshold = 115;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--push') push = true;
    else if (a === '--title' && argv[i + 1]) customTitle = argv[++i];
    else if (a === '--scan-y' && argv[i + 1]) scanY = parseFloat(argv[++i]);
    else if (a === '--threshold' && argv[i + 1]) threshold = parseInt(argv[++i], 10);
    else if (!a.startsWith('--') && !url) url = a;
  }
  return { url, customTitle, push, scanY, threshold };
}

function slugify(str) {
  return (
    str
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || `song-${Date.now()}`
  );
}

function findChromeBinary() {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:/Program Files/Google/Chrome/Application/chrome.exe',
          'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
          'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
          'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];

  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error('Google Chrome ou Microsoft Edge introuvable pour le scan optique.');
  }
  return found;
}

async function ensureYtDlp() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  if (fs.existsSync(YT_DLP_EXE)) return;
  console.log('Téléchargement de yt-dlp portable...');
  const res = await fetch(YT_DLP_URL);
  if (!res.ok) throw new Error(`Échec téléchargement yt-dlp (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(YT_DLP_EXE, buf);
  if (process.platform !== 'win32') fs.chmodSync(YT_DLP_EXE, 0o755);
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js') return 'application/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.png') return 'image/png';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  return 'application/octet-stream';
}

function startStaticServer(videoPath) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/__video.mp4') {
        const stat = fs.statSync(videoPath);
        const range = req.headers.range;
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Type', 'video/mp4');
        if (range) {
          const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
          const start = parseInt(startStr, 10) || 0;
          const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Content-Length': end - start + 1
          });
          fs.createReadStream(videoPath, { start, end }).pipe(res);
        } else {
          res.writeHead(200, { 'Content-Length': stat.size });
          fs.createReadStream(videoPath).pipe(res);
        }
        return;
      }

      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const full = path.join(DIST_DIR, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        res.writeHead(200, { 'Content-Type': getMimeType(full) });
        fs.createReadStream(full).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function run() {
  const { url, customTitle, push, scanY, threshold } = parseArgs(process.argv.slice(2));
  if (!url) {
    console.error('Usage: npm run import-youtube -- "<URL_YOUTUBE>" [--title "Titre"] [--push]');
    process.exit(1);
  }

  await ensureYtDlp();
  const chromeExe = findChromeBinary();

  console.log('1/4 — Récupération du titre et téléchargement MP4 via yt-dlp...');
  const titleOut = execFileSync(YT_DLP_EXE, ['--get-title', '--no-playlist', url], {
    encoding: 'utf8'
  }).trim();
  const finalTitle = customTitle || titleOut || `YouTube Piano ${Date.now()}`;
  const slug = slugify(finalTitle);
  const videoOut = path.join(CACHE_DIR, `${slug}.mp4`);

  if (!fs.existsSync(videoOut)) {
    execFileSync(
      YT_DLP_EXE,
      [
        '--no-playlist',
        '-f',
        'bestvideo[ext=mp4][height<=720]/best[ext=mp4][height<=720]/best',
        '-o',
        videoOut,
        url
      ],
      { stdio: 'inherit' }
    );
  }

  console.log('2/4 — Build de l’application si nécessaire...');
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit', shell: true });

  console.log('3/4 — Extraction optique des notes via Chrome headless...');
  const { server, port } = await startStaticServer(videoOut);
  const userDataDir = path.join(CACHE_DIR, 'chrome_scan_profile');
  fs.mkdirSync(userDataDir, { recursive: true });
  const cdpPort = 9340 + Math.floor(Math.random() * 50);

  const chrome = spawn(
    chromeExe,
    [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--autoplay-policy=no-user-gesture-required',
      `http://127.0.0.1:${port}/?headlessScan=1`
    ],
    { stdio: 'pipe' }
  );

  try {
    let wsUrl = null;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 300));
      try {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
        const page = list.find((t) => t.type === 'page' && t.url.includes('headlessScan=1'));
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {}
    }
    if (!wsUrl) throw new Error('Connexion DevTools Chrome échouée.');

    const ws = new WebSocket(wsUrl);
    await new Promise((res) => ws.addEventListener('open', res));
    let id = 1;
    const send = (method, params = {}) =>
      new Promise((res) => {
        const cid = id++;
        const h = (ev) => {
          const msg = JSON.parse(ev.data);
          if (msg.id === cid) {
            ws.removeEventListener('message', h);
            res(msg);
          }
        };
        ws.addEventListener('message', h);
        ws.send(JSON.stringify({ id: cid, method, params }));
      });

    await send('Runtime.enable');
    await new Promise((r) => setTimeout(r, 1200));

    const optsJson = JSON.stringify({ scanYRatio: scanY, brightnessThreshold: threshold });
    const evalRes = await send('Runtime.evaluate', {
      expression: `window.__runHeadlessVideoScan('/__video.mp4', ${optsJson})`,
      awaitPromise: true,
      returnByValue: true
    });
    ws.close();

    const value = evalRes?.result?.result?.value;
    if (!value || !value.base64Midi) {
      throw new Error('Aucune donnée MIDI retournée par le scanner optique.');
    }

    fs.mkdirSync(SONGS_DIR, { recursive: true });
    const midiFileName = `${slug}.mid`;
    const midiPath = path.join(SONGS_DIR, midiFileName);
    fs.writeFileSync(midiPath, Buffer.from(value.base64Midi, 'base64'));

    const catalog = fs.existsSync(CATALOG_PATH) ? JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8')) : [];
    const filtered = catalog.filter((e) => e.file !== midiFileName);
    filtered.push({
      id: `catalog-${slug}`,
      title: finalTitle,
      subtitle: 'Importé depuis YouTube',
      file: midiFileName
    });
    fs.writeFileSync(CATALOG_PATH, JSON.stringify(filtered, null, 2) + '\n');

    console.log(`4/4 — Terminé ! ${value.noteCount} notes extraites -> public/songs/${midiFileName}`);

    if (push) {
      console.log('Push automatique vers GitHub Pages...');
      execFileSync('git', ['add', 'public/songs'], { stdio: 'inherit' });
      execFileSync('git', ['commit', '-m', `Add YouTube extracted song: ${finalTitle}`], { stdio: 'inherit' });
      execFileSync('git', ['push'], { stdio: 'inherit' });
      console.log('Poussé sur GitHub ! GitHub Pages sera mis à jour dans ~45s.');
    }
  } finally {
    chrome.kill();
    server.close();
  }
}

run().catch((err) => {
  console.error('Erreur:', err.message || err);
  process.exit(1);
});

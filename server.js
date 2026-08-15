// BloxOff multiplayer relay (Node + ws)
// Usage:
//   npm install ws
//   node server.js
// Then open the page over http://localhost:8000
//
// Protocol (all JSON):
//   client -> server:
//     { t: 'hello', name: string, game: string }    // on connect
//     { t: 'state', id: string, pos:[x,y,z], rot:y, vy, name, game, chat? }
//     { t: 'chat', id: string, msg: string }
//     { t: 'leave', id: string }
//   server -> client:
//     { t: 'welcome', id: string, players: [...] }  // on connect, current roster
//     { t: 'join', id, name, game, pos:[x,y,z] }    // someone joined
//     { t: 'state', id, pos, rot, vy, game, chat? }// someone updated
//     { t: 'chat', id, name, msg }                  // chat broadcast
//     { t: 'leave', id }                            // someone left

const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = process.env.PORT ? Number(process.env.PORT) : 8000;
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon'
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.join(ROOT, urlPath);
  if (!filePath.startsWith(ROOT)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    res.end(data);
  });
});

const wss = new WebSocket.Server({ server });

// Roster of currently-connected players
const players = new Map(); // id -> { id, name, game, ws, pos, rot, vy, lastSeen }
const SPAWN_POS = [0, 1.5, 0];

function send(ws, msg) {
  if (ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(msg)); } catch {}
  }
}

function broadcast(msg, exceptId) {
  const payload = JSON.stringify(msg);
  for (const [, p] of players) {
    if (p.ws.readyState === WebSocket.OPEN && p.id !== exceptId) {
      try { p.ws.send(payload); } catch {}
    }
  }
}

function makeId() {
  return 'p_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
}

wss.on('connection', (ws) => {
  const id = makeId();
  const player = {
    id, ws,
    name: 'Guest',
    game: 'obby',
    pos: SPAWN_POS.slice(),
    rot: 0,
    vy: 0,
    lastSeen: Date.now()
  };
  players.set(id, player);

  send(ws, { t: 'welcome', id, players: snapshot() });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.t === 'hello') {
      if (typeof msg.name === 'string') player.name = String(msg.name).slice(0, 20) || 'Guest';
      if (typeof msg.game === 'string') player.game = msg.game.slice(0, 16);
      broadcast({ t: 'join', id, name: player.name, game: player.game, pos: player.pos }, id);
      return;
    }

    if (msg.t === 'state') {
      if (Array.isArray(msg.pos) && msg.pos.length === 3) {
        player.pos = [clamp(+msg.pos[0] || 0, -200, 200), clamp(+msg.pos[1] || 0, -10, 200), clamp(+msg.pos[2] || 0, -200, 200)];
      }
      if (typeof msg.rot === 'number') player.rot = msg.rot;
      if (typeof msg.vy === 'number') player.vy = msg.vy;
      if (typeof msg.game === 'string') player.game = msg.game.slice(0, 16);
      player.lastSeen = Date.now();
      // Forward state (without the ws object) to everyone else, include chat if attached
      const fwd = { t: 'state', id, pos: player.pos, rot: player.rot, vy: player.vy, game: player.game };
      if (typeof msg.chat === 'string' && msg.chat) fwd.chat = msg.chat.slice(0, 120);
      broadcast(fwd, id);
      return;
    }

    if (msg.t === 'chat') {
      const text = String(msg.msg || '').slice(0, 120).trim();
      if (!text) return;
      broadcast({ t: 'chat', id, name: player.name, msg: text });
      return;
    }

    if (msg.t === 'leave') {
      try { ws.close(); } catch {}
    }
  });

  ws.on('close', () => {
    if (players.get(id) === player) {
      players.delete(id);
      broadcast({ t: 'leave', id });
    }
  });

  ws.on('error', () => {
    try { ws.close(); } catch {}
  });
});

function snapshot() {
  const out = [];
  for (const [, p] of players) {
    out.push({ id: p.id, name: p.name, game: p.game, pos: p.pos, rot: p.rot });
  }
  return out;
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

server.listen(PORT, () => {
  console.log(`BloxOff server listening on http://localhost:${PORT}`);
  console.log('Open that URL in your browser. Other devices on the LAN can join too.');
});

const { WebSocketServer } = require('ws');
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 10000;
const rooms = new Map();
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('Nebula Multiplayer server online');
});
const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });

const randRoom = () => Math.random().toString(36).slice(2, 7).toUpperCase();
function roomFor(code) {
  if (!rooms.has(code)) rooms.set(code, { players: new Map(), name: code, world: null, hostId: null, size: 'medium' });
  return rooms.get(code);
}
function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}
function publicPlayer(p) {
  return {
    id: p.id, name: p.name, x: p.x, y: p.y, mass: p.mass, score: p.score,
    alive: p.alive !== false, skin: p.skin, pet: p.pet, cells: p.alive === false ? [] : (p.cells || [])
  };
}
function roomList() {
  return [...rooms.entries()].filter(([code, r]) => code !== 'PUBLIC' && r.players.size)
    .map(([code, r]) => ({ code, name: r.name || code, count: r.players.size, size: r.size || 'medium' }));
}
function broadcast(room, obj, except) {
  const msg = JSON.stringify(obj);
  for (const p of room.players.values()) {
    if (p.ws !== except && p.ws.readyState === p.ws.OPEN) p.ws.send(msg);
  }
}
function validNumber(n, min, max) {
  return Number.isFinite(n) && n >= min && n <= max;
}

wss.on('connection', ws => {
  let player = null, room = null;
  ws.on('message', raw => {
    try {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;

      if (m.type === 'listRooms') {
        send(ws, { type: 'roomsList', rooms: roomList() });
        return;
      }

      if (m.type === 'join') {
        if (player && room) {
          room.players.delete(player.id);
          if (room.hostId === player.id) room.hostId = room.players.keys().next().value || null;
          broadcast(room, { type: 'playerLeft', id: player.id, hostId: room.hostId });
          if (!room.players.size) rooms.delete(player.room);
        }
        const code = (m.room || '').toUpperCase().trim() || randRoom();
        if (code.length > 24) return send(ws, { type: 'error', message: 'Invalid room name' });
        room = roomFor(code);
        room.name = String(m.roomName || code).slice(0, 24);
        if (room.players.size === 0) {
          room.size = code === 'PUBLIC' ? 'medium' : (['small', 'medium', 'large', 'huge'].includes(m.roomSize) ? m.roomSize : 'medium');
        }
        player = {
          id: crypto.randomUUID(), name: String(m.name || 'Player').slice(0, 18),
          x: 0, y: 0, mass: 100, score: 10, alive: true, cells: [],
          skin: String(m.skin || 'default').slice(0, 80), pet: String(m.pet || '').slice(0, 30),
          room: code, ws
        };
        room.players.set(player.id, player);
        if (!room.hostId) room.hostId = player.id;
        send(ws, {
          type: 'joined', id: player.id, room: code, hostId: room.hostId,
          size: room.size || 'medium', world: room.world,
          players: [...room.players.values()].filter(p => p !== player).map(publicPlayer)
        });
        broadcast(room, { type: 'playerJoined', player: publicPlayer(player) }, ws);
        return;
      }

      if (!player || !room) {
        send(ws, { type: 'error', message: 'Join a room before sending game data' });
        return;
      }

      if (m.type === 'respawn') {
        player.alive = true;
        player.score = 10;
        player.mass = 10;
        player.cells = [];
        player.x = 0; player.y = 0;
        broadcast(room, { type: 'playerRespawned', player: publicPlayer(player) });
        return;
      }

      if (m.type === 'worldState' && player.id === room.hostId) {
        const w = m.world;
        if (w && Array.isArray(w.foods) && Array.isArray(w.viruses) && Array.isArray(w.galaxies) && Array.isArray(w.coins)) {
          room.world = w;
          broadcast(room, { type: 'worldState', world: w }, ws);
        }
        return;
      }

      if (m.type === 'eatPlayer') {
        const victim = room.players.get(String(m.victimId || ''));
        if (!victim || victim.id === player.id || victim.alive === false || player.alive === false ||
            !victim.cells?.length || !player.cells?.length) return;
        let valid = false;
        for (const a of player.cells) {
          for (const b of victim.cells) {
            const dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy);
            if (a.mass > b.mass * 1.15 && d < Math.max(a.radius * 0.85, a.radius - b.radius * 0.15)) {
              valid = true; break;
            }
          }
          if (valid) break;
        }
        if (!valid) return;
        const award = Math.max(0, Math.floor(Number(victim.score) || 0));
        victim.cells = [];
        victim.mass = 0;
        victim.score = 0;
        victim.alive = false;
        player.score = Math.max(10, Math.floor(Number(player.score) || 10)) + award;
        broadcast(room, { type: 'playerEaten', victimId: victim.id, killerId: player.id, award, killerScore: player.score });
        broadcast(room, { type: 'playerState', player: publicPlayer(victim) });
        broadcast(room, { type: 'playerState', player: publicPlayer(player) });
        return;
      }

      if (m.type === 'chat') {
        const text = String(m.text || '').trim().slice(0, 240);
        if (text) broadcast(room, { type: 'chat', id: player.id, name: player.name, text });
        return;
      }

      // Eject/launch events are validated and relayed safely; malformed pellets cannot crash Node.
      if (m.type === 'eject') {
        const p = m.pellet;
        if (!p || ![p.x, p.y, p.vx, p.vy, p.mass, p.radius].every(Number.isFinite)) return;
        if (!validNumber(p.x, -1e7, 1e7) || !validNumber(p.y, -1e7, 1e7) ||
            !validNumber(p.vx, -5000, 5000) || !validNumber(p.vy, -5000, 5000) ||
            !validNumber(p.mass, 1, 1000) || !validNumber(p.radius, 1, 1000)) return;
        broadcast(room, {
          type: 'eject', id: player.id,
          pellet: { x: p.x, y: p.y, vx: p.vx, vy: p.vy, mass: p.mass, radius: p.radius,
            color: String(p.color || '#5eead4').slice(0, 20), expiresIn: 5000 }
        }, ws);
        return;
      }

      if (m.type === 'state') {
        if (player.alive === false) {
          // A dead player stays score 0 and invisible until the explicit respawn event.
          player.score = 0; player.mass = 0; player.cells = [];
          broadcast(room, { type: 'playerState', player: publicPlayer(player) }, ws);
          return;
        }
        if (validNumber(m.x, -1e7, 1e7)) player.x = m.x;
        if (validNumber(m.y, -1e7, 1e7)) player.y = m.y;
        if (validNumber(m.mass, 1, 1e7)) player.mass = m.mass;
        if (validNumber(m.score, 10, 1e9)) player.score = Math.floor(m.score);
        if (typeof m.name === 'string') player.name = m.name.slice(0, 18);
        if (typeof m.skin === 'string') player.skin = m.skin.slice(0, 80);
        if (typeof m.pet === 'string') player.pet = m.pet.slice(0, 30);
        if (Array.isArray(m.cells)) {
          player.cells = m.cells.slice(0, 16).map(c => ({
            x: Number(c.x), y: Number(c.y), mass: Number(c.mass), radius: Number(c.radius)
          })).filter(c => validNumber(c.x, -1e7, 1e7) && validNumber(c.y, -1e7, 1e7) &&
            validNumber(c.mass, 1, 1e7) && validNumber(c.radius, 1, 1e5));
        }
        broadcast(room, { type: 'playerState', player: publicPlayer(player) }, ws);
      }
    } catch (err) {
      console.error('Nebula message handler recovered from error:', err?.message || err);
      try { send(ws, { type: 'error', message: 'Invalid game message; server kept running' }); } catch {}
    }
  });

  ws.on('close', () => {
    if (player && room) {
      room.players.delete(player.id);
      if (room.hostId === player.id) {
        room.hostId = room.players.keys().next().value || null;
        room.world = null;
      }
      broadcast(room, { type: 'playerLeft', id: player.id, hostId: room.hostId });
      if (!room.players.size) rooms.delete(player.room);
    }
  });
  ws.on('error', err => console.warn('Nebula socket error:', err?.message || err));
});

server.listen(PORT, () => console.log(`Nebula server listening on ${PORT}`));

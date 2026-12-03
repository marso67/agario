const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors({ origin: '*' }));
app.get('/', (req, res) => {
  res.send('<h1>🟢 Agario server работает!</h1><p>WebSocket endpoint. Играйте на https://marso67.github.io/agario/</p>');
});
const server = http.createServer(app);

// ⬅️ ВАЖНО: polling первым, upgrade: false — чтобы не пытаться перейти на WebSocket
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  transports: ['polling'],
  allowEIO3: true,
  pingInterval: 10000,
  pingTimeout: 30000
});

io.engine.on('connection_error', (err) => {
  console.log('[conn_err]', err.code, err.message, err.req?.headers?.origin);
});

// ===== КОНСТАНТЫ (точные из исходника agar.su) =====
const CFG = {
  WORLD: 10000,
  WORLD_HALF: 5000,
  FOOD_COUNT: 2000,
  FOOD_MASS: 1,
  FOOD_MASS_MAX: 4,
  VIRUS_COUNT: 50,
  VIRUS_MASS: 100,
  VIRUS_EXPLODE_PIECES: 16,
  BOTS: 30,
  BASE_SPEED: 2.2,
  SPEED_EXP: 0.435,
  MAX_CELLS: 16,
  MIN_SPLIT_MASS: 20,
  MERGE_COOLDOWN: 15,
  SPLIT_IMPULSE: 32,
  FRICTION: 0.88,
  EJECT_MASS: 15,
  EJECT_SIZE: 35,        // ⬅️ из исходника
  EAT_RATIO: 1.15,
  TICK_MS: 1000 / 30
};

const getR = m => Math.sqrt(m * 100);
const rnd = (a, b) => a + Math.random() * (b - a);
const speedFor = m => Math.max(0.8, CFG.BASE_SPEED * Math.pow(20 / m, CFG.SPEED_EXP));

// ===== СОСТОЯНИЕ =====
const players = new Map();
const foods = [];
const viruses = [];
const bots = [];
const pellets = [];
let onlineCount = 0, maxOnline = 0, nextFoodId = 0;

// ===== ЕДА: детерминированные позиции (из исходника) =====
const FOOD_PALETTE = ['#ff3333','#ff9900','#ffe14a','#33dd44','#22c8ff','#4477ff','#e040fb','#ff4d88'];
function foodColorHex(id) {
  return FOOD_PALETTE[(Math.imul(id | 0, 747796405) >>> 0) % 8];
}
function foodPosition(id) {
  const w = CFG.WORLD, h = CFG.WORLD;
  return { x: (id % 1000) / 1000 * w, y: ((id * id) % 1000) / 1000 * h };
}
function spawnFood(id) {
  const pos = foodPosition(id);
  const mass = CFG.FOOD_MASS + Math.floor(Math.random() * 4);
  return { id, x: pos.x, y: pos.y, mass, r: Math.ceil(Math.sqrt(100 * mass)), color: foodColorHex(id) };
}
for (let i = 0; i < CFG.FOOD_COUNT; i++) foods.push(spawnFood(i));

// ===== ВИРУСЫ =====
function spawnVirus() {
  return { x: rnd(-CFG.WORLD_HALF, CFG.WORLD_HALF), y: rnd(-CFG.WORLD_HALF, CFG.WORLD_HALF),
    r: 35 + Math.random() * 20, mass: CFG.VIRUS_MASS, spikes: 16 };
}
for (let i = 0; i < CFG.VIRUS_COUNT; i++) viruses.push(spawnVirus());

// ===== БОТЫ =====
const BOT_NAMES = ['bot_alpha','bot_beta','bot_gamma','bot_delta','bot_epsilon','bot_zeta','bot_eta','bot_theta'];
const BOT_COLORS = ['#ff4757','#ffa502','#2ed573','#1e90ff','#a55eea','#ff6b81','#7bed9f','#70a1ff'];
function spawnBot() {
  return { x: rnd(-CFG.WORLD_HALF, CFG.WORLD_HALF), y: rnd(-CFG.WORLD_HALF, CFG.WORLD_HALF),
    mass: rnd(15, 200), nick: BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)] + Math.floor(Math.random() * 999),
    color: BOT_COLORS[Math.floor(Math.random() * BOT_COLORS.length)], r: 0, tx: 0, ty: 0, vx: 0, vy: 0 };
}
for (let i = 0; i < CFG.BOTS; i++) bots.push(spawnBot());

// ===== СОЕДИНЕНИЕ =====
io.on('connection', (socket) => {
  console.log('[+] подключился:', socket.id);
  onlineCount++;
  if (onlineCount > maxOnline) maxOnline = onlineCount;
  io.emit('online', { count: onlineCount, max: maxOnline });

  socket.on('join', (data) => {
    players.set(socket.id, {
      id: socket.id,
      nick: String(data.nick || 'anon').slice(0, 15),
      color: data.color || '#ff4757',
      skin: data.skin || null,
      cells: [{ x: rnd(-CFG.WORLD_HALF + 1000, CFG.WORLD_HALF - 1000),
        y: rnd(-CFG.WORLD_HALF + 1000, CFG.WORLD_HALF - 1000),
        mass: 20, vx: 0, vy: 0, mergeCooldown: 0, r: getR(20), tx: 0, ty: 0 }]
    });
    socket.emit('welcome', { id: socket.id, maxOnline });
    console.log(`[+] ${data.nick} зашёл`);
  });

  socket.on('input', (tx, ty) => {
    const p = players.get(socket.id);
    if (!p) return;
    for (const c of p.cells) { c.tx = tx; c.ty = ty; }
  });

  socket.on('split', () => {
    const p = players.get(socket.id);
    if (!p) return;
    const add = [];
    for (const c of p.cells) {
      if (p.cells.length + add.length >= CFG.MAX_CELLS) break;
      if (c.mass < CFG.MIN_SPLIT_MASS * 2) continue;
      const half = c.mass / 2; c.mass = half;
      const dx = c.tx - c.x, dy = c.ty - c.y;
      const d = Math.hypot(dx, dy) || 1;
      const off = getR(half) + 2;
      add.push({ x: c.x + dx/d*off, y: c.y + dy/d*off, mass: half,
        vx: dx/d*CFG.SPLIT_IMPULSE, vy: dy/d*CFG.SPLIT_IMPULSE,
        mergeCooldown: CFG.MERGE_COOLDOWN, r: getR(half), tx: c.tx, ty: c.ty });
      c.vx = -dx/d*CFG.SPLIT_IMPULSE*0.5; c.vy = -dy/d*CFG.SPLIT_IMPULSE*0.5;
      c.mergeCooldown = CFG.MERGE_COOLDOWN;
    }
    p.cells.push(...add);
  });

  socket.on('eject', () => {
    const p = players.get(socket.id);
    if (!p) return;
    for (const c of p.cells) {
      if (c.mass < 100) continue;
      c.mass -= CFG.EJECT_MASS;
      const dx = c.tx - c.x, dy = c.ty - c.y;
      const d = Math.hypot(dx, dy) || 1;
      pellets.push({ x: c.x + dx/d*getR(c.mass), y: c.y + dy/d*getR(c.mass),
        mass: CFG.EJECT_MASS, r: CFG.EJECT_SIZE, vx: dx/d*25, vy: dy/d*25, color: p.color });
    }
  });

  socket.on('disconnect', () => {
    players.delete(socket.id);
    onlineCount--;
    io.emit('online', { count: onlineCount, max: maxOnline });
    console.log('[-] отключился:', socket.id);
  });
});

// ===== ИГРОВОЙ ЦИКЛ =====
function gameTick() {
  const dt = CFG.TICK_MS / 1000;

  // Движение игроков
  for (const p of players.values()) {
    for (const c of p.cells) {
      const dx = c.tx - c.x, dy = c.ty - c.y;
      const d = Math.hypot(dx, dy);
      if (d > 2) {
        const sp = speedFor(c.mass);
        c.vx += (dx/d) * sp * 0.15;
        c.vy += (dy/d) * sp * 0.15;
      }
      c.vx *= CFG.FRICTION; c.vy *= CFG.FRICTION;
      c.x += c.vx; c.y += c.vy;
      c.x = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, c.x));
      c.y = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, c.y));
      c.r = getR(c.mass);
      if (c.mergeCooldown > 0) c.mergeCooldown -= dt;
    }
    // Слияние своих
    for (let i = 0; i < p.cells.length; i++) {
      for (let j = i + 1; j < p.cells.length; j++) {
        const a = p.cells[i], b = p.cells[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1;
        const min = a.r + b.r + 1;
        if (d < min) {
          if (a.mergeCooldown <= 0 && b.mergeCooldown <= 0) {
            a.mass += b.mass; p.cells.splice(j, 1); j--;
          } else {
            const f = (min - d) * 0.5;
            a.vx -= dx/d*f; a.vy -= dy/d*f;
            b.vx += dx/d*f; b.vy += dy/d*f;
          }
        }
      }
    }
  }

  // ИИ ботов
  for (const b of bots) {
    b.r = getR(b.mass);
    let tx = b.tx, ty = b.ty, flee = false;
    for (const p of players.values()) {
      for (const c of p.cells) {
        const d = Math.hypot(c.x - b.x, c.y - b.y);
        if (d < 400 && c.mass > b.mass * 1.2) {
          tx = b.x - (c.x - b.x) * 2; ty = b.y - (c.y - b.y) * 2; flee = true; break;
        }
      }
      if (flee) break;
    }
    if (!flee) {
      for (const p of players.values()) {
        for (const c of p.cells) {
          const d = Math.hypot(c.x - b.x, c.y - b.y);
          if (d < 300 && b.mass > c.mass * 1.2) { tx = c.x; ty = c.y; break; }
        }
      }
    }
    if (!flee && (!tx || Math.hypot(tx - b.x, ty - b.y) < 30 || Math.random() < 0.03)) {
      let best = null, bd = Infinity;
      for (const f of foods) {
        const d = Math.hypot(f.x - b.x, f.y - b.y);
        if (d < bd && d < 500) { bd = d; best = f; }
      }
      if (best) { tx = best.x; ty = best.y; }
    }
    const dx = tx - b.x, dy = ty - b.y;
    const d = Math.hypot(dx, dy) || 1;
    const sp = speedFor(b.mass);
    b.x += dx/d*sp; b.y += dy/d*sp;
    b.x = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, b.x));
    b.y = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, b.y));
    b.tx = tx; b.ty = ty;
  }

  const allCells = [];
  for (const p of players.values()) for (const c of p.cells) allCells.push({ cell: c, owner: p });
  for (const b of bots) allCells.push({ cell: b, owner: null });

  // Еда
  for (const { cell } of allCells) {
    for (let i = foods.length - 1; i >= 0; i--) {
      const f = foods[i];
      if (Math.abs(f.x - cell.x) < cell.r && Math.abs(f.y - cell.y) < cell.r) {
        cell.mass += f.mass; foods.splice(i, 1);
      }
    }
  }
  // Порошки
  for (const { cell } of allCells) {
    for (let i = pellets.length - 1; i >= 0; i--) {
      const p = pellets[i];
      if (Math.abs(p.x - cell.x) < cell.r && Math.abs(p.y - cell.y) < cell.r) {
        cell.mass += p.mass; pellets.splice(i, 1);
      }
    }
  }
  for (let i = pellets.length - 1; i >= 0; i--) {
    const p = pellets[i];
    p.x += p.vx; p.y += p.vy; p.vx *= 0.9; p.vy *= 0.9;
    p.x = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, p.x));
    p.y = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, p.y));
  }

  // Вирусы
  for (const { cell, owner } of allCells) {
    for (let i = viruses.length - 1; i >= 0; i--) {
      const v = viruses[i];
      if (Math.hypot(cell.x - v.x, cell.y - v.y) < cell.r) {
        if (cell.mass >= v.mass + 10) {
          cell.mass += v.mass; viruses.splice(i, 1);
        } else {
          const maxP = Math.min(CFG.VIRUS_EXPLODE_PIECES, CFG.MAX_CELLS - (owner ? owner.cells.length : 0) + 1);
          if (maxP > 1) {
            const main = cell.mass * 0.5;
            const small = (cell.mass - main) / (maxP - 1);
            cell.mass = main; cell.mergeCooldown = CFG.MERGE_COOLDOWN;
            for (let k = 1; k < maxP; k++) {
              const a = Math.random() * Math.PI * 2;
              const off = getR(small) + 2;
              const nc = { x: cell.x + Math.cos(a)*off, y: cell.y + Math.sin(a)*off,
                mass: small, vx: Math.cos(a)*CFG.SPLIT_IMPULSE, vy: Math.sin(a)*CFG.SPLIT_IMPULSE,
                mergeCooldown: CFG.MERGE_COOLDOWN, r: getR(small), tx: cell.tx || cell.x, ty: cell.ty || cell.y };
              if (owner) owner.cells.push(nc);
            }
          }
          viruses.splice(i, 1);
        }
        break;
      }
    }
  }

  // Поглощение (свои не едят своих)
  for (let i = 0; i < allCells.length; i++) {
    for (let j = 0; j < allCells.length; j++) {
      if (i === j) continue;
      const a = allCells[i].cell, b = allCells[j].cell;
      const ao = allCells[i].owner, bo = allCells[j].owner;
      if (ao === bo) continue;
      if (a.r > b.r * CFG.EAT_RATIO && Math.hypot(a.x - b.x, a.y - b.y) < a.r) {
        a.mass += b.mass;
        if (bo) { const idx = bo.cells.indexOf(b); if (idx >= 0) bo.cells.splice(idx, 1); }
        else { const idx = bots.indexOf(b); if (idx >= 0) bots.splice(idx, 1, spawnBot()); }
      }
    }
  }

  while (foods.length < CFG.FOOD_COUNT) foods.push(spawnFood(nextFoodId++));
  while (viruses.length < CFG.VIRUS_COUNT) viruses.push(spawnVirus());

  // Отправка
  const state = [];
  for (const p of players.values()) for (const c of p.cells) state.push({
    id: p.id, nick: p.nick, color: p.color, skin: p.skin,
    x: c.x, y: c.y, mass: Math.round(c.mass), r: c.r });
  for (const b of bots) state.push({
    id: 'bot', nick: b.nick, color: b.color, skin: null,
    x: b.x, y: b.y, mass: Math.round(b.mass), r: b.r });

  io.emit('state', {
    players: state,
    foods: foods.map(f => ({ x: f.x, y: f.y, r: f.r, color: f.color })),
    viruses: viruses.map(v => ({ x: v.x, y: v.y, r: v.r })),
    pellets: pellets.map(p => ({ x: p.x, y: p.y, r: p.r, color: p.color })),
    online: onlineCount,
    ts: Date.now()
  });
}

setInterval(gameTick, CFG.TICK_MS);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Agario server running on port ${PORT}`);
  console.log(`📊 World: ${CFG.WORLD}x${CFG.WORLD} (-${CFG.WORLD_HALF}..${CFG.WORLD_HALF})`);
  console.log(`🎮 Bots: ${CFG.BOTS}, Food: ${CFG.FOOD_COUNT}, Viruses: ${CFG.VIRUS_COUNT}`);
});

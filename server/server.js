const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
app.get('/', (req, res) => {
  res.send('<h1>🟢 Agario server работает!</h1><p>WebSocket endpoint. Играйте на https://marso67.github.io/agario/</p>');
});
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

// ===== КОНСТАНТЫ ИЗ ОРИГИНАЛА AGAR.SU =====
const CFG = {
  WORLD: 10000,
  WORLD_HALF: 5000,  // карта от -5000 до 5000
  FOOD_MASS_MIN: 1,
  FOOD_MASS_MAX: 4,
  FOOD_COUNT: 2000,
  VIRUS_COUNT: 50,
  VIRUS_MASS: 100,
  VIRUS_EXPLODE_PIECES: 16,
  BOTS: 30,
  BASE_SPEED: 2.2,
  SPEED_EXP: 0.435,
  RADIUS_K: 10,
  MAX_CELLS: 16,
  MIN_SPLIT_MASS: 20,
  MERGE_COOLDOWN: 15,
  SPLIT_IMPULSE: 32,
  FRICTION: 0.88,
  EJECT_MASS: 15,
  EJECT_SIZE: 35,
  EAT_RATIO: 1.15,
  RESPAWN_FOOD: 30000,
  RESPAWN_VIRUS: 120000,
  TICK_MS: 1000 / 30,
  CAMERA_POS_SMOOTH: 29/30,  // 0.966
  CAMERA_ZOOM_SMOOTH: 9/10,  // 0.9
  CAMERA_AUTO_K: 64,
  CAMERA_AUTO_EXP: 0.4
};

// ===== ФОРМУЛЫ =====
const getR = m => Math.sqrt(m * 100);
const rnd = (a, b) => a + Math.random() * (b - a);
const speedFor = m => Math.max(0.8, CFG.BASE_SPEED * Math.pow(20 / m, CFG.SPEED_EXP));

// Детерминированная позиция еды (как в оригинале)
function foodPosition(id) {
  const w = CFG.WORLD;
  const h = CFG.WORLD;
  const x = (id % 1000) / 1000 * w;
  const y = ((id * id) % 1000) / 1000 * h;
  return { x, y };
}

// Цвет вируса по размеру (как в оригинале)
function virusColor(size) {
  const s = size | 0;
  if (s >= 131) return "#ff3200";
  if (s >= 126) return "#ff6400";
  if (s >= 121) return "#ff9600";
  if (s >= 116) return "#ffc800";
  if (s >= 111) return "#fbff00";
  if (s >= 105) return "#80ff00";
  return "#00ff00";
}

// ===== СОСТОЯНИЕ МИРА =====
const players = new Map();
const foods = [];
const viruses = [];
const bots = [];
const pellets = [];
let onlineCount = 0;
let maxOnline = 0;
let nextFoodId = 0;
let nextVirusId = 0x80000000; // 2147483648 как в оригинале

// ===== ЕДА =====
const FOOD_COLORS = ['#ff3333','#ff9900','#ffe14a','#33dd44','#22c8ff','#4477ff','#e040fb','#ff4d88'];
function spawnFood(id) {
  const pos = foodPosition(id || nextFoodId++);
  const mass = CFG.FOOD_MASS_MIN + Math.floor(Math.random() * (CFG.FOOD_MASS_MAX - CFG.FOOD_MASS_MIN + 1));
  return {
    id: id || nextFoodId++,
    x: pos.x,
    y: pos.y,
    mass: mass,
    r: Math.ceil(Math.sqrt(100 * mass)),
    color: FOOD_COLORS[(id || 0) % FOOD_COLORS.length]
  };
}
for (let i = 0; i < CFG.FOOD_COUNT; i++) foods.push(spawnFood(i));

// ===== ВИРУСЫ =====
function spawnVirus(id) {
  const r = 35 + Math.random() * 20;
  return {
    id: id || nextVirusId++,
    x: rnd(-CFG.WORLD_HALF, CFG.WORLD_HALF),
    y: rnd(-CFG.WORLD_HALF, CFG.WORLD_HALF),
    r: r,
    mass: CFG.VIRUS_MASS,
    spikes: 16,
    color: virusColor(r)
  };
}
for (let i = 0; i < CFG.VIRUS_COUNT; i++) viruses.push(spawnVirus(i));

// ===== БОТЫ =====
const BOT_NAMES = ['bot_alpha','bot_beta','bot_gamma','bot_delta','bot_epsilon','bot_zeta','bot_eta','bot_theta'];
const BOT_COLORS = ['#ff4757','#ffa502','#2ed573','#1e90ff','#a55eea','#ff6b81','#7bed9f','#70a1ff'];
function spawnBot() {
  return {
    x: rnd(-CFG.WORLD_HALF, CFG.WORLD_HALF),
    y: rnd(-CFG.WORLD_HALF, CFG.WORLD_HALF),
    mass: rnd(15, 200),
    nick: BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)] + Math.floor(Math.random() * 999),
    color: BOT_COLORS[Math.floor(Math.random() * BOT_COLORS.length)],
    r: 0,
    tx: 0, ty: 0,
    vx: 0, vy: 0,
    isBot: true
  };
}
for (let i = 0; i < CFG.BOTS; i++) bots.push(spawnBot());

// ===== ПОДКЛЮЧЕНИЕ ИГРОКА =====
io.on('connection', (socket) => {
  console.log('[+] подключился:', socket.id);
  onlineCount++;
  if (onlineCount > maxOnline) maxOnline = onlineCount;
  io.emit('online', { count: onlineCount, max: maxOnline });

  socket.on('join', (data) => {
    players.set(socket.id, {
      id: socket.id,
      nick: data.nick || 'anon',
      color: data.color || '#ff4757',
      skin: data.skin || null,
      cells: [{
        x: rnd(-CFG.WORLD_HALF + 1000, CFG.WORLD_HALF - 1000),
        y: rnd(-CFG.WORLD_HALF + 1000, CFG.WORLD_HALF - 1000),
        mass: 20,
        vx: 0, vy: 0,
        mergeCooldown: 0,
        r: getR(20),
        tx: 0, ty: 0
      }]
    });
    socket.emit('welcome', { id: socket.id, maxOnline });
    console.log(`[+] ${data.nick} зашёл в игру`);
  });

  socket.on('input', (tx, ty) => {
    const p = players.get(socket.id);
    if (!p) return;
    for (const cell of p.cells) {
      cell.tx = tx;
      cell.ty = ty;
    }
  });

  socket.on('split', () => {
    const p = players.get(socket.id);
    if (!p) return;
    const newCells = [];
    for (const cell of p.cells) {
      if (p.cells.length + newCells.length >= CFG.MAX_CELLS) break;
      if (cell.mass < CFG.MIN_SPLIT_MASS * 2) continue;
      const half = cell.mass / 2;
      cell.mass = half;
      const dx = cell.tx - cell.x;
      const dy = cell.ty - cell.y;
      const d = Math.hypot(dx, dy) || 1;
      const offset = getR(half) + 2;
      const newCell = {
        x: cell.x + (dx / d) * offset,
        y: cell.y + (dy / d) * offset,
        mass: half,
        vx: (dx / d) * CFG.SPLIT_IMPULSE,
        vy: (dy / d) * CFG.SPLIT_IMPULSE,
        mergeCooldown: CFG.MERGE_COOLDOWN,
        r: getR(half),
        tx: cell.tx, ty: cell.ty
      };
      cell.vx = -(dx / d) * (CFG.SPLIT_IMPULSE * 0.5);
      cell.vy = -(dy / d) * (CFG.SPLIT_IMPULSE * 0.5);
      cell.mergeCooldown = CFG.MERGE_COOLDOWN;
      newCells.push(newCell);
    }
    p.cells.push(...newCells);
  });

  socket.on('eject', () => {
    const p = players.get(socket.id);
    if (!p) return;
    for (const cell of p.cells) {
      if (cell.mass < 100) continue;
      cell.mass -= CFG.EJECT_MASS;
      const dx = cell.tx - cell.x;
      const dy = cell.ty - cell.y;
      const d = Math.hypot(dx, dy) || 1;
      pellets.push({
        x: cell.x + (dx / d) * getR(cell.mass),
        y: cell.y + (dy / d) * getR(cell.mass),
        mass: CFG.EJECT_MASS,
        r: CFG.EJECT_SIZE,
        vx: (dx / d) * 25,
        vy: (dy / d) * 25,
        color: p.color
      });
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
  // --- Движение игроков ---
  for (const p of players.values()) {
    for (const cell of p.cells) {
      const dx = cell.tx - cell.x;
      const dy = cell.ty - cell.y;
      const d = Math.hypot(dx, dy);
      if (d > 2) {
        const sp = speedFor(cell.mass);
        cell.vx += (dx / d) * sp * 0.15;
        cell.vy += (dy / d) * sp * 0.15;
      }
      cell.vx *= CFG.FRICTION;
      cell.vy *= CFG.FRICTION;
      cell.x += cell.vx;
      cell.y += cell.vy;
      cell.x = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, cell.x));
      cell.y = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, cell.y));
      cell.r = getR(cell.mass);
      if (cell.mergeCooldown > 0) cell.mergeCooldown -= CFG.TICK_MS / 1000;
    }

    // Слияние клеток игрока
    for (let i = 0; i < p.cells.length; i++) {
      for (let j = i + 1; j < p.cells.length; j++) {
        const a = p.cells[i], b = p.cells[j];
        if (a.mergeCooldown > 0 || b.mergeCooldown > 0) {
          const dx = b.x - a.x, dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 1;
          const minDist = a.r + b.r + 1;
          if (d < minDist) {
            const force = (minDist - d) * 0.5;
            a.vx -= (dx / d) * force;
            a.vy -= (dy / d) * force;
            b.vx += (dx / d) * force;
            b.vy += (dy / d) * force;
          }
          continue;
        }
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        if (d < (a.r + b.r) * 0.8) {
          a.mass += b.mass;
          p.cells.splice(j, 1);
          j--;
        }
      }
    }
  }

  // --- ИИ ботов ---
  for (const b of bots) {
    b.r = getR(b.mass);
    let targetX = b.tx, targetY = b.ty;
    let flee = false;

    for (const p of players.values()) {
      for (const cell of p.cells) {
        const d = Math.hypot(cell.x - b.x, cell.y - b.y);
        if (d < 400 && cell.mass > b.mass * 1.2) {
          targetX = b.x - (cell.x - b.x) * 2;
          targetY = b.y - (cell.y - b.y) * 2;
          flee = true;
          break;
        }
      }
      if (flee) break;
    }

    if (!flee) {
      for (const p of players.values()) {
        for (const cell of p.cells) {
          const d = Math.hypot(cell.x - b.x, cell.y - b.y);
          if (d < 300 && b.mass > cell.mass * 1.2) {
            targetX = cell.x;
            targetY = cell.y;
            break;
          }
        }
      }
    }

    if (!flee && (!targetX || Math.hypot(targetX - b.x, targetY - b.y) < 30 || Math.random() < 0.03)) {
      let bestFood = null, bestDist = Infinity;
      for (const f of foods) {
        const d = Math.hypot(f.x - b.x, f.y - b.y);
        if (d < bestDist && d < 500) { bestDist = d; bestFood = f; }
      }
      if (bestFood) { targetX = bestFood.x; targetY = bestFood.y; }
    }

    const dx = targetX - b.x, dy = targetY - b.y;
    const d = Math.hypot(dx, dy) || 1;
    const sp = speedFor(b.mass);
    b.vx = (dx / d) * sp;
    b.vy = (dy / d) * sp;
    b.x += b.vx;
    b.y += b.vy;
    b.x = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, b.x));
    b.y = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, b.y));
    b.tx = targetX;
    b.ty = targetY;
  }

  // --- Поедание еды ---
  const allCells = [];
  for (const p of players.values()) {
    for (const cell of p.cells) allCells.push({ cell, owner: p });
  }
  for (const b of bots) allCells.push({ cell: b, owner: null });

  for (const { cell } of allCells) {
    for (let i = foods.length - 1; i >= 0; i--) {
      const f = foods[i];
      if (Math.abs(f.x - cell.x) < cell.r && Math.abs(f.y - cell.y) < cell.r) {
        cell.mass += f.mass;
        foods.splice(i, 1);
      }
    }
  }

  // --- Поедание порошков ---
  for (const { cell } of allCells) {
    for (let i = pellets.length - 1; i >= 0; i--) {
      const p = pellets[i];
      if (Math.abs(p.x - cell.x) < cell.r && Math.abs(p.y - cell.y) < cell.r) {
        cell.mass += p.mass;
        pellets.splice(i, 1);
      }
    }
  }

  // --- Движение порошков ---
  for (let i = pellets.length - 1; i >= 0; i--) {
    const p = pellets[i];
    p.x += p.vx; p.y += p.vy;
    p.vx *= 0.9; p.vy *= 0.9;
    p.x = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, p.x));
    p.y = Math.max(-CFG.WORLD_HALF, Math.min(CFG.WORLD_HALF, p.y));
  }

  // --- Столкновение с вирусами ---
  for (const { cell, owner } of allCells) {
    for (let i = viruses.length - 1; i >= 0; i--) {
      const v = viruses[i];
      const d = Math.hypot(cell.x - v.x, cell.y - v.y);
      if (d < cell.r) {
        if (cell.mass >= v.mass + 10) {
          cell.mass += v.mass;
          viruses.splice(i, 1);
        } else {
          const maxPieces = Math.min(CFG.VIRUS_EXPLODE_PIECES, CFG.MAX_CELLS - (owner ? owner.cells.length : 0) + 1);
          if (maxPieces > 1) {
            const mainMass = cell.mass * 0.5;
            const smallMass = (cell.mass - mainMass) / (maxPieces - 1);
            cell.mass = mainMass;
            cell.mergeCooldown = CFG.MERGE_COOLDOWN;
            for (let k = 1; k < maxPieces; k++) {
              const angle = Math.random() * Math.PI * 2;
              const offset = getR(smallMass) + 2;
              const newCell = {
                x: cell.x + Math.cos(angle) * offset,
                y: cell.y + Math.sin(angle) * offset,
                mass: smallMass,
                vx: Math.cos(angle) * CFG.SPLIT_IMPULSE,
                vy: Math.sin(angle) * CFG.SPLIT_IMPULSE,
                mergeCooldown: CFG.MERGE_COOLDOWN,
                r: getR(smallMass),
                tx: cell.tx || cell.x,
                ty: cell.ty || cell.y
              };
              if (owner) owner.cells.push(newCell);
            }
          }
          viruses.splice(i, 1);
        }
        break;
      }
    }
  }

  // --- Поглощение игроков/ботов ---
  for (let i = 0; i < allCells.length; i++) {
    for (let j = 0; j < allCells.length; j++) {
      if (i === j) continue;
      const a = allCells[i].cell, b = allCells[j].cell;
      const aOwner = allCells[i].owner, bOwner = allCells[j].owner;
      if (aOwner === bOwner) continue;
      if (a.r > b.r * CFG.EAT_RATIO && Math.hypot(a.x - b.x, a.y - b.y) < a.r) {
        a.mass += b.mass;
        if (bOwner) {
          const idx = bOwner.cells.indexOf(b);
          if (idx >= 0) bOwner.cells.splice(idx, 1);
        } else {
          const idx = bots.indexOf(b);
          if (idx >= 0) bots.splice(idx, 1, spawnBot());
        }
      }
    }
  }

  // --- Респавн еды и вирусов ---
  while (foods.length < CFG.FOOD_COUNT) foods.push(spawnFood());
  while (viruses.length < CFG.VIRUS_COUNT) viruses.push(spawnVirus());

  // --- Отправка состояния всем ---
  const state = [];
  for (const p of players.values()) {
    for (const cell of p.cells) {
      state.push({
        id: p.id,
        nick: p.nick,
        color: p.color,
        skin: p.skin,
        x: cell.x,
        y: cell.y,
        mass: Math.round(cell.mass),
        r: cell.r,
        isPlayer: true
      });
    }
  }
  for (const b of bots) {
    state.push({
      id: 'bot_' + bots.indexOf(b),
      nick: b.nick,
      color: b.color,
      skin: null,
      x: b.x,
      y: b.y,
      mass: Math.round(b.mass),
      r: b.r,
      isPlayer: false
    });
  }

  io.emit('state', {
    players: state,
    foods: foods.map(f => ({ x: f.x, y: f.y, r: f.r, color: f.color })),
    viruses: viruses.map(v => ({ x: v.x, y: v.y, r: v.r, color: v.color })),
    pellets: pellets.map(p => ({ x: p.x, y: p.y, r: p.r, color: p.color })),
    online: onlineCount,
    worldBounds: { left: -CFG.WORLD_HALF, top: -CFG.WORLD_HALF, right: CFG.WORLD_HALF, bottom: CFG.WORLD_HALF }
  });
}

setInterval(gameTick, CFG.TICK_MS);

// ===== ЗАПУСК =====
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Agario server running on port ${PORT}`);
  console.log(`📊 World size: ${CFG.WORLD}x${CFG.WORLD} (from ${-CFG.WORLD_HALF} to ${CFG.WORLD_HALF})`);
  console.log(`🎮 Bots: ${CFG.BOTS}, Food: ${CFG.FOOD_COUNT}, Viruses: ${CFG.VIRUS_COUNT}`);
});

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// ===== КОНФИГ =====
const CFG = {
  WORLD: 10000,
  FOOD_COUNT: 3000,
  FOOD_MASS: 6,
  VIRUS_COUNT: 70,
  VIRUS_MASS: 100,
  VIRUS_EXPLODE_PIECES: 16,
  BOTS: 30,
  BASE_SPEED: 3.25,
  MASS_EXP: 0.44,
  MAX_CELLS: 16,
  MIN_CELL_MASS: 10,
  MERGE_COOLDOWN: 60,
  EJECT_MASS: 15,
  EAT_DIFFERENCE: 100,
  RADIUS_CONSTANT: 4.3
};

const getR = m => Math.sqrt(m) * CFG.RADIUS_CONSTANT;
const rnd = (a, b) => a + Math.random() * (b - a);
const speedFor = m => Math.max(0.8, CFG.BASE_SPEED * Math.pow(20 / m, CFG.MASS_EXP));

// ===== ИГРОКИ =====
const players = new Map(); // id -> { nick, color, skin, cells: [] }
let onlineCount = 0;
let maxOnline = 0;

// ===== ЕДА =====
const foods = [];
const spawnFood = () => ({
  x: rnd(0, CFG.WORLD),
  y: rnd(0, CFG.WORLD),
  r: 17,
  mass: CFG.FOOD_MASS,
  color: ['#ff3333','#ff9900','#ffe14a','#33dd44','#22c8ff','#4477ff','#e040fb','#ff4d88'][Math.floor(Math.random() * 8)]
});
for (let i = 0; i < CFG.FOOD_COUNT; i++) foods.push(spawnFood());

// ===== ВИРУСЫ =====
const viruses = [];
const spawnVirus = () => ({
  x: rnd(0, CFG.WORLD),
  y: rnd(0, CFG.WORLD),
  r: 35 + Math.random() * 20,
  mass: CFG.VIRUS_MASS,
  spikes: 16
});
for (let i = 0; i < CFG.VIRUS_COUNT; i++) viruses.push(spawnVirus());

// ===== БОТЫ =====
const bots = [];
const spawnBot = () => ({
  x: rnd(0, CFG.WORLD),
  y: rnd(0, CFG.WORLD),
  mass: rnd(15, 300),
  nick: 'bot' + Math.floor(Math.random() * 999),
  color: ['#ff4757','#ffa502','#2ed573','#1e90ff','#a55eea','#ff6b81'][Math.floor(Math.random() * 6)],
  r: 0,
  tx: 0,
  ty: 0
});
for (let i = 0; i < CFG.BOTS; i++) bots.push(spawnBot());

// ===== ПОДКЛЮЧЕНИЕ ИГРОКА =====
io.on('connection', (socket) => {
  console.log('[+] подключился:', socket.id);
  onlineCount++;
  if (onlineCount > maxOnline) maxOnline = onlineCount;

  // Игрок заходит в игру
  socket.on('join', (data) => {
    players.set(socket.id, {
      id: socket.id,
      nick: data.nick || 'anon',
      color: data.color || '#ff4757',
      skin: data.skin || null,
      cells: [{
        x: rnd(0, CFG.WORLD),
        y: rnd(0, CFG.WORLD),
        mass: 20,
        vx: 0,
        vy: 0,
        mergeCooldown: 0,
        r: getR(20)
      }]
    });
    socket.emit('welcome', { id: socket.id, maxOnline });
    io.emit('online', { count: onlineCount, max: maxOnline });
  });

  // Движение мыши
  socket.on('input', (tx, ty) => {
    const p = players.get(socket.id);
    if (p) {
      for (const cell of p.cells) {
        cell.tx = tx;
        cell.ty = ty;
      }
    }
  });

  // Разделение (пробел)
  socket.on('split', () => {
    const p = players.get(socket.id);
    if (!p) return;
    const newCells = [];
    for (const cell of p.cells) {
      if (p.cells.length + newCells.length >= CFG.MAX_CELLS) break;
      if (cell.mass < CFG.MIN_CELL_MASS * 2) continue;
      const half = cell.mass / 2;
      cell.mass = half;
      const dx = (cell.tx || cell.x) - cell.x;
      const dy = (cell.ty || cell.y) - cell.y;
      const d = Math.hypot(dx, dy) || 1;
      const offset = getR(half) + 2;
      const newCell = {
        x: cell.x + (dx / d) * offset,
        y: cell.y + (dy / d) * offset,
        mass: half,
        vx: (dx / d) * 32,
        vy: (dy / d) * 32,
        mergeCooldown: CFG.MERGE_COOLDOWN,
        r: getR(half),
        tx: cell.tx,
        ty: cell.ty
      };
      cell.vx = -(dx / d) * 16;
      cell.vy = -(dy / d) * 16;
      cell.mergeCooldown = CFG.MERGE_COOLDOWN;
      newCells.push(newCell);
    }
    p.cells.push(...newCells);
  });

  // Выброс массы (W)
  socket.on('eject', () => {
    const p = players.get(socket.id);
    if (!p) return;
    for (const cell of p.cells) {
      if (cell.mass < 100) continue;
      cell.mass -= CFG.EJECT_MASS;
      const dx = (cell.tx || cell.x) - cell.x;
      const dy = (cell.ty || cell.y) - cell.y;
      const d = Math.hypot(dx, dy) || 1;
      socket.emit('pellet', {
        x: cell.x + (dx / d) * getR(cell.mass),
        y: cell.y + (dy / d) * getR(cell.mass),
        vx: (dx / d) * 25,
        vy: (dy / d) * 25,
        mass: CFG.EJECT_MASS,
        color: p.color
      });
    }
  });

  // Отключение
  socket.on('disconnect', () => {
    players.delete(socket.id);
    onlineCount--;
    io.emit('online', { count: onlineCount, max: maxOnline });
    console.log('[-] отключился:', socket.id);
  });
});

// ===== ИГРОВОЙ ЦИКЛ (30 раз в секунду) =====
setInterval(() => {
  // Движение игроков
  for (const p of players.values()) {
    for (const cell of p.cells) {
      if (cell.tx !== undefined) {
        const dx = cell.tx - cell.x;
        const dy = cell.ty - cell.y;
        const d = Math.hypot(dx, dy);
        if (d > 2) {
          const sp = speedFor(cell.mass);
          cell.vx += (dx / d) * sp * 0.15;
          cell.vy += (dy / d) * sp * 0.15;
        }
      }
      cell.vx *= 0.88;
      cell.vy *= 0.88;
      cell.x += cell.vx;
      cell.y += cell.vy;
      cell.x = Math.max(0, Math.min(CFG.WORLD, cell.x));
      cell.y = Math.max(0, Math.min(CFG.WORLD, cell.y));
      cell.r = getR(cell.mass);
      if (cell.mergeCooldown > 0) cell.mergeCooldown -= 1 / 30;
    }

    // Слияние клеток
    for (let i = 0; i < p.cells.length; i++) {
      for (let j = i + 1; j < p.cells.length; j++) {
        const a = p.cells[i], b = p.cells[j];
        if (a.mergeCooldown > 0 || b.mergeCooldown > 0) continue;
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        const minDist = a.r + b.r;
        if (d < minDist * 0.8) {
          a.mass += b.mass;
          p.cells.splice(j, 1);
          j--;
        }
      }
    }
  }

  // Движение ботов
  for (const b of bots) {
    b.r = getR(b.mass);
    if (!b.tx || Math.hypot(b.tx - b.x, b.ty - b.y) < 20 || Math.random() < 0.02) {
      const f = foods[Math.floor(Math.random() * foods.length)];
      if (f) { b.tx = f.x; b.ty = f.y; }
    }
    const dx = b.tx - b.x, dy = b.ty - b.y;
    const d = Math.hypot(dx, dy) || 1;
    const sp = speedFor(b.mass);
    b.x += (dx / d) * sp;
    b.y += (dy / d) * sp;
    b.x = Math.max(0, Math.min(CFG.WORLD, b.x));
    b.y = Math.max(0, Math.min(CFG.WORLD, b.y));
  }

  // Поедание еды
  const allCells = [];
  for (const p of players.values()) {
    for (const cell of p.cells) {
      allCells.push({ cell, owner: p });
    }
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

  // Поедание игроков/ботов
  for (let i = 0; i < allCells.length; i++) {
    for (let j = 0; j < allCells.length; j++) {
      if (i === j) continue;
      const a = allCells[i].cell, b = allCells[j].cell;
      const aOwner = allCells[i].owner, bOwner = allCells[j].owner;
      if (aOwner === bOwner) continue; // свои не едят своих
      if (a.r > b.r * 1.15 && Math.hypot(a.x - b.x, a.y - b.y) < a.r) {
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

  // Отправка состояния всем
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
        mass: cell.mass,
        r: cell.r
      });
    }
  }
  for (const b of bots) {
    state.push({
      id: 'bot',
      nick: b.nick,
      color: b.color,
      skin: null,
      x: b.x,
      y: b.y,
      mass: b.mass,
      r: b.r
    });
  }

  io.emit('state', {
    players: state,
    foods: foods.slice(0, 500), // отправляем только видимую еду
    viruses: viruses,
    online: onlineCount
  });
}, 1000 / 30);

// ===== ЗАПУСК =====
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Сервер запущен на порту ${PORT}`);
});

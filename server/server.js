const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const players = new Map();
let onlineCount = 0;
let maxOnline = 0;

io.on('connection', (socket) => {
  console.log('[+] подключился:', socket.id);
  onlineCount++;
  if (onlineCount > maxOnline) maxOnline = onlineCount;

  socket.on('join', (data) => {
    players.set(socket.id, {
      id: socket.id,
      nick: data.nick || 'anon',
      color: data.color || '#ff4757',
      x: Math.random() * 10000,
      y: Math.random() * 10000,
      mass: 20
    });
    socket.emit('welcome', { id: socket.id, maxOnline });
    io.emit('online', { count: onlineCount, max: maxOnline });
  });

  socket.on('input', (tx, ty) => {
    const p = players.get(socket.id);
    if (p) { p.tx = tx; p.ty = ty; }
  });

  socket.on('disconnect', () => {
    players.delete(socket.id);
    onlineCount--;
    io.emit('online', { count: onlineCount, max: maxOnline });
  });
});

// Игровой цикл 30 Гц
setInterval(() => {
  const state = [...players.values()].map(p => ({
    id: p.id, nick: p.nick, color: p.color,
    x: p.x, y: p.y, mass: p.mass
  }));
  io.emit('state', state);
}, 1000 / 30);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🚀 Сервер на порту ${PORT}`));

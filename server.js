const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

const rooms = new Map();

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

io.on('connection', (socket) => {
  socket.on('create-room', ({ playerName }, callback) => {
    const code = generateRoomCode();
    rooms.set(code, {
      players: [{ id: socket.id, name: playerName || 'Chủ phòng', color: 'w' }],
      state: null
    });
    socket.join(code);
    socket.data.roomCode = code;
    callback({ ok: true, code, color: 'w' });
  });

  socket.on('join-room', ({ code, playerName }, callback) => {
    const roomCode = (code || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return callback({ ok: false, error: 'Mã phòng không tồn tại.' });
    if (room.players.length >= 2) return callback({ ok: false, error: 'Phòng đã đủ 2 người.' });

    const guest = { id: socket.id, name: playerName || 'Khách', color: 'b' };
    room.players.push(guest);
    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    callback({ ok: true, code: roomCode, color: 'b', players: room.players });
    io.to(roomCode).emit('room-ready', { players: room.players });
  });

  socket.on('sync-state', ({ code, payload }) => {
    const room = rooms.get(code);
    if (!room) return;
    room.state = payload;
    socket.to(code).emit('state-updated', payload);
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);
    room.players = room.players.filter((p) => p.id !== socket.id);
    socket.to(code).emit('opponent-left');
    if (room.players.length === 0) rooms.delete(code);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`UNO Chess Server đang chạy tại cổng ${PORT}`));
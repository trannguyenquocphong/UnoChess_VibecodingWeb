const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 15000,
  pingTimeout: 30000
});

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

function getWaitingRooms() {
  const list = [];
  for (const [code, room] of rooms.entries()) {
    if (room.players.length === 1) {
      list.push({
        code,
        hostName: room.players[0].name,
        createdAt: room.createdAt
      });
    }
  }
  return list;
}

function broadcastRoomList() {
  io.emit('rooms-list', getWaitingRooms());
}

function removePlayerFromRoom(socket) {
  const code = socket.data.roomCode;
  if (!code || !rooms.has(code)) return;

  const room = rooms.get(code);
  const leaving = room.players.find((p) => p.id === socket.id);
  room.players = room.players.filter((p) => p.id !== socket.id);
  room.rematchVotes.delete(socket.id);
  socket.leave(code);
  socket.data.roomCode = null;

  console.log(`[LEAVE] ${leaving?.name || socket.id} rời phòng ${code}`);

  if (room.players.length === 0) {
    rooms.delete(code);
    console.log(`[DELETE] Đã xóa phòng rỗng ${code}`);
  } else {
    io.to(code).emit('opponent-left', {
      code,
      name: leaving?.name || 'Đối thủ'
    });
  }
  broadcastRoomList();
}

io.on('connection', (socket) => {
  console.log(`[CONNECT] ${socket.id}`);

  socket.on('list-rooms', (callback) => {
    if (typeof callback === 'function') {
      callback({ ok: true, rooms: getWaitingRooms() });
    }
  });

  socket.on('create-room', (data, callback) => {
    removePlayerFromRoom(socket);

    const playerName = (data?.playerName || data?.name || 'Chủ phòng').trim();
    const code = generateRoomCode();
    const host = { id: socket.id, name: playerName, color: 'w' };

    rooms.set(code, {
      code,
      players: [host],
      state: data?.state || null,
      rematchVotes: new Set(),
      createdAt: Date.now()
    });

    socket.join(code);
    socket.data.roomCode = code;
    console.log(`[CREATE] Phòng ${code} tạo bởi ${playerName} (${socket.id})`);

    if (typeof callback === 'function') {
      callback({
        ok: true,
        code,
        roomCode: code,
        color: 'w',
        players: [host]
      });
    }
    broadcastRoomList();
  });

  socket.on('join-room', (data, callback) => {
    const roomCode = (data?.code || data?.roomCode || '').trim().toUpperCase();
    const playerName = (data?.playerName || data?.name || 'Khách').trim();
    const room = rooms.get(roomCode);

    if (!room) {
      console.log(`[JOIN FAIL] Không tìm thấy phòng ${roomCode}`);
      if (typeof callback === 'function') {
        return callback({ ok: false, error: 'Mã phòng không tồn tại hoặc chủ phòng đã thoát.' });
      }
      return;
    }

    if (room.players.some((p) => p.id === socket.id)) {
      if (typeof callback === 'function') {
        return callback({ ok: false, error: 'Bạn đã ở trong phòng này rồi.' });
      }
      return;
    }

    if (room.players.length >= 2) {
      if (typeof callback === 'function') {
        return callback({ ok: false, error: 'Phòng đã đủ 2 người.' });
      }
      return;
    }

    removePlayerFromRoom(socket);

    const guest = { id: socket.id, name: playerName, color: 'b' };
    room.players.push(guest);
    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    const host = room.players.find((p) => p.color === 'w');
    const readyPayload = {
      code: roomCode,
      roomCode,
      players: room.players,
      white: host,
      black: guest,
      hostName: host?.name || 'Chủ phòng',
      guestName: guest.name,
      state: room.state
    };

    const socketsInRoom = io.sockets.adapter.rooms.get(roomCode)?.size || 0;
    console.log(`[JOIN OK] ${playerName} vào phòng ${roomCode} (tổng socket trong phòng: ${socketsInRoom})`);

    if (typeof callback === 'function') {
      callback({ ok: true, color: 'b', ...readyPayload });
    }

    io.to(roomCode).emit('room-ready', readyPayload);
    broadcastRoomList();
  });

  socket.on('sync-state', (data) => {
    const roomCode = (data?.code || data?.roomCode || socket.data.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return;

    const payload = data?.payload !== undefined ? data.payload : data;
    room.state = payload;
    socket.to(roomCode).emit('state-updated', payload);
  });

  socket.on('surrender', (data) => {
    const roomCode = (data?.code || data?.roomCode || socket.data.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return;

    const player = room.players.find((p) => p.id === socket.id);
    io.to(roomCode).emit('player-surrendered', {
      code: roomCode,
      color: player?.color || data?.color,
      name: player?.name || 'Người chơi'
    });
  });

  socket.on('request-rematch', (data) => {
    const roomCode = (data?.code || data?.roomCode || socket.data.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return;

    room.rematchVotes.add(socket.id);
    const player = room.players.find((p) => p.id === socket.id);

    if (room.rematchVotes.size >= 2) {
      room.rematchVotes.clear();
      room.state = null;
      io.to(roomCode).emit('rematch-start', {
        code: roomCode,
        players: room.players
      });
    } else {
      socket.to(roomCode).emit('rematch-requested', {
        code: roomCode,
        color: player?.color,
        name: player?.name || 'Đối thủ'
      });
    }
  });

  socket.on('leave-room', () => {
    removePlayerFromRoom(socket);
  });

  socket.on('disconnect', (reason) => {
    console.log(`[DISCONNECT] ${socket.id} (${reason})`);
    removePlayerFromRoom(socket);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`UNO Chess Server đang chạy tại cổng ${PORT}`));

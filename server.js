const express = require('express');
const app = express();
const https = require('https');
const http = require('http'); // For redirector
const fs = require('fs');
const path = require('path');
const os = require('os');

const options = {
  key: fs.readFileSync(path.join(__dirname, 'key.pem')),
  cert: fs.readFileSync(path.join(__dirname, 'cert.pem'))
};

const server = https.createServer(options, app);
const { Server } = require("socket.io");
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public/index.html'));
});

// Store users in rooms: roomId -> [socketId, ...] (Socket.IO adapter handles this, but good to know)

io.on('connection', (socket) => {
  console.log('A user connected:', socket.id);

  socket.on('join-room', (roomId, userId) => {
    console.log(`User ${userId} joined room ${roomId}`);
    socket.join(roomId);
    // Broadcast to others in the room that a new user connected
    socket.to(roomId).emit('user-connected', userId);

    socket.on('disconnect', () => {
      console.log(`User ${userId} disconnected`);
      socket.to(roomId).emit('user-disconnected', userId);
    });
  });

  // Relay WebRTC signals
  socket.on('offer', (payload) => {
    // payload: { target: targetUserId, caller: myUserId, sdp: sessionDescription }
    io.to(payload.target).emit('offer', payload);
  });

  socket.on('answer', (payload) => {
    // payload: { target: targetUserId, caller: myUserId, sdp: sessionDescription }
    io.to(payload.target).emit('answer', payload);
  });

  socket.on('ice-candidate', (payload) => {
    // payload: { target: targetUserId, candidate: candidate }
    io.to(payload.target).emit('ice-candidate', payload);
  });
});

function getLocalIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

const PORT = process.env.PORT || 3000;
const localIp = getLocalIp();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n=== WebRTC Server Running ===`);
  console.log(`Local Access:   https://localhost:${PORT}`);
  console.log(`Network Access: https://${localIp}:${PORT}`);
  console.log(`\nNote: Please accept the self-signed certificate warning in your browser.`);
});

// Optional: HTTP Redirector
const redirectApp = express();
redirectApp.use((req, res) => {
    // Note: req.hostname might not include port, but we want to redirect to the HTTPS port on the same host
    // If accessed via IP, hostname is IP.
    const targetHost = req.hostname; 
    res.redirect(`https://${targetHost}:${PORT}${req.url}`);
});
const httpPort = 3001;
http.createServer(redirectApp).listen(httpPort, '0.0.0.0', () => {
    console.log(`HTTP Redirector running on http://localhost:${httpPort} (redirects to HTTPS)`);
});

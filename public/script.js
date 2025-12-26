const socket = io();
const videoGrid = document.getElementById('video-grid');
const joinScreen = document.getElementById('join-screen');
const roomInput = document.getElementById('room-input');
const joinBtn = document.getElementById('join-btn');

const peers = {}; // userId -> RTCPeerConnection
let localStream;
let myUserId = '';

const rtcConfig = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
    ]
};

joinBtn.addEventListener('click', async () => {
    const roomId = roomInput.value;
    if (!roomId) return alert("Please enter a room ID");

    try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        
        joinScreen.style.display = 'none';
        videoGrid.style.display = 'grid';
        
        // Show my video
        const myVideo = document.createElement('video');
        myVideo.muted = true; // Mute my own video
        addVideoStream(myVideo, localStream);

        // Join room
        socket.emit('join-room', roomId, socket.id);
        myUserId = socket.id;

    } catch (err) {
        console.error("Error accessing media devices:", err);
        alert("Could not access camera/microphone");
    }
});

// Socket Events

socket.on('user-connected', (userId) => {
    console.log("User connected: " + userId);
    // Initiate call to the new user
    connectToNewUser(userId, localStream);
});

socket.on('user-disconnected', (userId) => {
    if (peers[userId]) {
        peers[userId].close();
        delete peers[userId];
    }
    const video = document.getElementById(userId);
    if (video) video.remove();
});

socket.on('offer', async (payload) => {
    // payload: { target, caller, sdp }
    console.log("Received offer from: " + payload.caller);
    const pc = createPeerConnection(payload.caller);
    peers[payload.caller] = pc;

    await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    socket.emit('answer', {
        target: payload.caller,
        caller: socket.id,
        sdp: answer
    });
});

socket.on('answer', async (payload) => {
    // payload: { target, caller, sdp }
    console.log("Received answer from: " + payload.caller);
    const pc = peers[payload.caller];
    if (pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    }
});

socket.on('ice-candidate', async (payload) => {
    // payload: { target, candidate }
    const pc = peers[payload.caller]; // Wait, the payload needs 'caller' to know who sent it
    // Wait, in server.js: 
    // socket.on('ice-candidate', (payload) => { io.to(payload.target).emit('ice-candidate', payload); });
    // So payload received here is exactly what was sent.
    // I need to include 'caller' in the ice-candidate payload from the sender side.
    
    if (pc && payload.candidate) {
        try {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch (e) {
            console.error("Error adding ice candidate", e);
        }
    }
});


function createPeerConnection(targetUserId) {
    const pc = new RTCPeerConnection(rtcConfig);

    // Add local tracks
    localStream.getTracks().forEach(track => pc.addTrack(track, localStream));

    // Handle ICE candidates
    pc.onicecandidate = event => {
        if (event.candidate) {
            socket.emit('ice-candidate', {
                target: targetUserId,
                caller: socket.id, // Add caller ID so receiver knows who it is
                candidate: event.candidate
            });
        }
    };

    // Handle remote stream
    pc.ontrack = event => {
        const existingVideo = document.getElementById(targetUserId);
        if (existingVideo) return; // Already have video for this user?

        const video = document.createElement('video');
        video.id = targetUserId; // Use userId as ID to remove later
        addVideoStream(video, event.streams[0]);
    };

    return pc;
}

async function connectToNewUser(userId, stream) {
    const pc = createPeerConnection(userId);
    peers[userId] = pc;

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    socket.emit('offer', {
        target: userId,
        caller: socket.id,
        sdp: offer
    });
}

function addVideoStream(video, stream) {
    video.srcObject = stream;
    video.addEventListener('loadedmetadata', () => {
        video.play();
    });
    videoGrid.append(video);
}

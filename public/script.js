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
        // Reduced video constraints for lower latency
        localStream = await navigator.mediaDevices.getUserMedia({ 
            video: {
                width: { ideal: 640 },
                height: { ideal: 480 },
                frameRate: { ideal: 20, max: 30 }
            },
            audio: true 
        });
        
        joinScreen.style.display = 'none';
        videoGrid.style.display = 'grid';
        
        // Show my video
        const myVideo = document.createElement('video');
        myVideo.muted = true; // Mute my own video
        addVideoStream(myVideo, localStream, 'local-video', true);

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
    const wrapper = document.getElementById(userId);
    if (wrapper) wrapper.remove();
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
    // payload: { target, caller, candidate }
    const pc = peers[payload.caller];
    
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
        const existingWrapper = document.getElementById(targetUserId);
        if (existingWrapper) return; // Already have video for this user?

        const video = document.createElement('video');
        // video.id = targetUserId; // ID is now on the wrapper
        const { statsDiv } = addVideoStream(video, event.streams[0], targetUserId);
        
        startStatsLoop(pc, statsDiv);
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

function addVideoStream(video, stream, userId = null, isLocal = false) {
    const wrapper = document.createElement('div');
    wrapper.className = 'video-wrapper';
    if (userId) wrapper.id = userId;
    
    const statsDiv = document.createElement('div');
    statsDiv.className = 'latency-display';
    statsDiv.innerText = 'Ping: - ms';
    if (isLocal) statsDiv.style.display = 'none';
    wrapper.appendChild(statsDiv);

    video.srcObject = stream;
    video.addEventListener('loadedmetadata', () => {
        video.play();
    });
    wrapper.appendChild(video);
    videoGrid.append(wrapper);
    
    return { wrapper, statsDiv };
}

function startStatsLoop(pc, statsDiv) {
    const loopId = setInterval(async () => {
        if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
            clearInterval(loopId);
            return;
        }
        try {
            const stats = await pc.getStats();
            let rtt = null;
            stats.forEach(report => {
                if (report.type === 'candidate-pair' && report.state === 'succeeded') {
                    rtt = report.currentRoundTripTime;
                }
            });
            
            if (rtt !== null) {
                statsDiv.innerText = `Ping: ${Math.round(rtt * 1000)} ms`;
            }
        } catch (e) {
            console.error("Error getting stats:", e);
        }
    }, 1000);
}

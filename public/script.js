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
    ],
    iceCandidatePoolSize: 10
};

joinBtn.addEventListener('click', async () => {
    const roomId = roomInput.value;
    if (!roomId) return alert("Please enter a room ID");

    try {
        // Reduced video constraints for lower latency
        // Using ideal constraints but allowing browser to go lower
        localStream = await navigator.mediaDevices.getUserMedia({ 
            video: {
                width: { ideal: 320 },
                height: { ideal: 240 },
                frameRate: { ideal: 30, max: 60 }, // Higher framerate can sometimes reduce input lag
                facingMode: 'user'
            },
            audio: {
                echoCancellation: false, // Disabling processing can reduce latency
                noiseSuppression: false,
                autoGainControl: false
            }
        });
        
        joinScreen.style.display = 'none';
        videoGrid.style.display = 'grid';
        
        // Show my video
        const myVideo = document.createElement('video');
        myVideo.muted = true; 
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
    console.log("Received answer from: " + payload.caller);
    const pc = peers[payload.caller];
    if (pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    }
});

socket.on('ice-candidate', async (payload) => {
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

    localStream.getTracks().forEach(track => pc.addTrack(track, localStream));

    pc.onicecandidate = event => {
        if (event.candidate) {
            socket.emit('ice-candidate', {
                target: targetUserId,
                caller: socket.id,
                candidate: event.candidate
            });
        }
    };

    pc.ontrack = event => {
        const existingWrapper = document.getElementById(targetUserId);
        if (existingWrapper) return; 

        // Extreme Low Latency: Set playoutDelayHint to 0
        // This tells the browser to buffer as little as possible
        const receiver = pc.getReceivers().find(r => r.track.id === event.track.id);
        if (receiver && receiver.playoutDelayHint !== undefined) {
            receiver.playoutDelayHint = 0;
            console.log("Set playoutDelayHint to 0 for low latency");
        }

        const video = document.createElement('video');
        // Ensure video plays inline and immediately
        video.playsInline = true;
        video.autoplay = true; 
        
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
    // Initial content
    statsDiv.innerHTML = 'Ping: - ms<br>Proc: - ms'; 
    if (isLocal) statsDiv.style.display = 'none';
    wrapper.appendChild(statsDiv);

    video.srcObject = stream;
    video.addEventListener('loadedmetadata', () => {
        video.play().catch(e => console.error("Auto-play failed", e));
    });
    wrapper.appendChild(video);
    videoGrid.append(wrapper);
    
    return { wrapper, statsDiv };
}

function startStatsLoop(pc, statsDiv) {
    let prevStats = {
        jitterBufferDelay: 0,
        jitterBufferEmittedCount: 0,
        totalDecodeTime: 0,
        framesDecoded: 0,
        timestamp: 0
    };

    const loopId = setInterval(async () => {
        if (pc.connectionState === 'closed' || pc.connectionState === 'failed') {
            clearInterval(loopId);
            return;
        }
        try {
            const stats = await pc.getStats();
            let rtt = null;
            let videoStats = null;

            stats.forEach(report => {
                if (report.type === 'candidate-pair' && report.state === 'succeeded') {
                    rtt = report.currentRoundTripTime;
                }
                if (report.type === 'inbound-rtp' && report.kind === 'video') {
                    videoStats = report;
                }
            });
            
            let displayText = '';

            // 1. Network RTT
            if (rtt !== null) {
                displayText += `Ping: ${Math.round(rtt * 1000)} ms`;
            } else {
                displayText += `Ping: - ms`;
            }

            // 2. Processing Latency (Jitter + Decode)
            if (videoStats) {
                // Calculate deltas to get instantaneous average over the last second
                const jitterDelta = (videoStats.jitterBufferDelay || 0) - prevStats.jitterBufferDelay;
                const countDelta = (videoStats.jitterBufferEmittedCount || 0) - prevStats.jitterBufferEmittedCount;
                
                const decodeTimeDelta = (videoStats.totalDecodeTime || 0) - prevStats.totalDecodeTime;
                const framesDecodedDelta = (videoStats.framesDecoded || 0) - prevStats.framesDecoded;

                let avgJitterMs = 0;
                if (countDelta > 0) {
                    avgJitterMs = (jitterDelta / countDelta) * 1000;
                }

                let avgDecodeMs = 0;
                if (framesDecodedDelta > 0) {
                    avgDecodeMs = (decodeTimeDelta / framesDecodedDelta) * 1000;
                }

                const totalProcMs = avgJitterMs + avgDecodeMs;
                displayText += `<br>Proc: ${Math.round(totalProcMs)} ms`;

                // Update prev stats
                prevStats = {
                    jitterBufferDelay: videoStats.jitterBufferDelay || 0,
                    jitterBufferEmittedCount: videoStats.jitterBufferEmittedCount || 0,
                    totalDecodeTime: videoStats.totalDecodeTime || 0,
                    framesDecoded: videoStats.framesDecoded || 0,
                    timestamp: videoStats.timestamp
                };
            } else {
                displayText += `<br>Proc: - ms`;
            }

            statsDiv.innerHTML = displayText;

        } catch (e) {
            console.error("Error getting stats:", e);
        }
    }, 1000);
}

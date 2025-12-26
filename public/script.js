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
        localStream = await navigator.mediaDevices.getUserMedia({ 
            video: {
                width: { ideal: 320 },
                height: { ideal: 240 },
                frameRate: { ideal: 30, max: 30 },
                facingMode: 'user'
            },
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
                latency: 0 // Attempt to request low latency audio
            }
        });

        // Optimization: Content Hint
        // 'motion' optimizes for fluidity (latency) over detail
        const videoTrack = localStream.getVideoTracks()[0];
        if (videoTrack) {
            videoTrack.contentHint = 'motion';
        }
        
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
    // Optimize SDP for latency
    answer.sdp = optimizeSdp(answer.sdp);
    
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
        const receiver = pc.getReceivers().find(r => r.track.id === event.track.id);
        if (receiver && receiver.playoutDelayHint !== undefined) {
            receiver.playoutDelayHint = 0;
            console.log("Set playoutDelayHint to 0 for low latency");
        }

        const video = document.createElement('video');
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
    // Optimize SDP for latency
    offer.sdp = optimizeSdp(offer.sdp);
    
    await pc.setLocalDescription(offer);

    socket.emit('offer', {
        target: userId,
        caller: socket.id,
        sdp: offer
    });
}

function optimizeSdp(sdp) {
    let newSdp = sdp;

    // 1. Audio: Reduce packet size to 10ms (Default 20ms)
    // This reduces the buffering delay at the encoder level
    if (newSdp.includes("a=rtpmap:111 opus/48000/2")) {
        // Check if fmtp line exists for Opus (111)
        if (newSdp.includes("a=fmtp:111")) {
             newSdp = newSdp.replace(/a=fmtp:111 (.*)/, "a=fmtp:111 $1;ptime=10;minptime=10");
        } else {
             // If no fmtp line, add it
             newSdp = newSdp.replace(/(a=rtpmap:111 opus\/48000\/2\r\n)/, "$1a=fmtp:111 ptime=10;minptime=10\r\n");
        }
    }

    // 2. Video: Limit Bandwidth (AS = Application Specific, in kbps)
    // Removed strict bandwidth limit to prevent sender-side buffering
    // if (!newSdp.includes("b=AS:")) {
    //    newSdp = newSdp.replace(/(m=video [^\r\n]+\r\n)/, "$1b=AS:500\r\n");
    // }

    return newSdp;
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
    
    let highLatencyCount = 0; // Track consecutive high latency readings

    const wrapper = statsDiv.parentElement;
    const video = wrapper.querySelector('video');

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
                // Split metrics for better diagnostics
                displayText += `<br>Jit: ${Math.round(avgJitterMs)} Dec: ${Math.round(avgDecodeMs)}`;

                // --- Adaptive Playback Rate Control (Smart Catch-up) ---
                if (video && !video.paused) {
                    const TARGET_JIT = 20; // ms - Good network jitter target
                    const HIGH_JIT = 60;   // ms - Starting to bloat
                    const MAX_DEC = 25;    // ms - If decode takes longer than this, phone is struggling
                    
                    // Logic: Only speed up if the device can handle the decoding speed
                    // If Decode time is high, speeding up will only cause more Jitter Buffer accumulation
                    
                    const canSpeedUp = avgDecodeMs < MAX_DEC;

                    if (!canSpeedUp && avgJitterMs > HIGH_JIT) {
                         // Device is overloaded. Speeding up won't help.
                         displayText += ` <span style="color:red">CPU!</span>`;
                         // Fallback: If we are stuck with high jitter and slow decode, 
                         // we might just have to accept it or try a mild reset.
                         if (video.playbackRate !== 1.0) video.playbackRate = 1.0;
                    } 
                    else {
                        // Healthy Decode time, safe to speed up
                        if (avgJitterMs > 150) {
                            if (video.playbackRate !== 15) {
                                console.log(`Jit high (${Math.round(avgJitterMs)}ms), boosting to 1.5x`);
                                video.playbackRate = 15;
                            }
                            displayText += ` <span style="color:orange">>></span>`;
                        } else if (avgJitterMs > HIGH_JIT) {
                            if (video.playbackRate !== 12) {
                                console.log(`Jit elevated (${Math.round(avgJitterMs)}ms), boosting to 1.2x`);
                                video.playbackRate = 12;
                            }
                            displayText += ` <span style="color:yellow">></span>`;
                        } else if (avgJitterMs > TARGET_JIT) {
                             if (video.playbackRate !== 1.5) {
                                video.playbackRate = 1.5; // Gentle catch-up
                            }
                        } else {
                            if (video.playbackRate !== 1.0) {
                                video.playbackRate = 1.0;
                            }
                        }
                    }

                    // Reset Logic (Nuclear) - Only if things are really broken
                    // If total latency is > 500ms for 3 seconds
                    if (totalProcMs > 500) {
                        highLatencyCount++;
                    } else {
                        highLatencyCount = 0;
                    }

                    if (highLatencyCount >= 3) {
                         console.log("Latency CRITICAL, performing HARD RESET");
                         video.pause();
                         setTimeout(() => {
                            video.play().catch(e => console.error("Resume failed", e));
                         }, 50);
                         highLatencyCount = 0;
                         displayText += ` <span style="color:red; font-weight:bold">RST</span>`;
                         video.playbackRate = 1.0;
                    } 

                    // Force playoutDelayHint
                    if (avgJitterMs > TARGET_JIT) {
                         const receiver = pc.getReceivers().find(r => r.track && r.track.kind === 'video');
                         if (receiver && receiver.playoutDelayHint !== 0) {
                             receiver.playoutDelayHint = 0;
                         }
                    }
                }
                // ---------------------------------------------------------

                // Update prev stats
                prevStats = {
                    jitterBufferDelay: videoStats.jitterBufferDelay || 0,
                    jitterBufferEmittedCount: videoStats.jitterBufferEmittedCount || 0,
                    totalDecodeTime: videoStats.totalDecodeTime || 0,
                    framesDecoded: videoStats.framesDecoded || 0,
                    timestamp: videoStats.timestamp
                };
            } else {
                displayText += `<br>Jit: - Dec: -`;
            }

            statsDiv.innerHTML = displayText;

        } catch (e) {
            console.error("Error getting stats:", e);
        }
    }, 1000);
}

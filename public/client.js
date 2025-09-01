// client.js

// Socket.IO ist global als `io` verfügbar, weil /socket.io/socket.io.js in index.html eingebunden ist
const socket = io();

// UI Elemente
const unlockOverlay = document.getElementById("unlockOverlay");
const unlockBtn = document.getElementById("unlockBtn");
const pttBtn = document.getElementById("pttBtn");
const lockTalk = document.getElementById("lockTalk");
const micState = document.getElementById("micState");
const peersList = document.getElementById("peers");
const peerCountEl = document.getElementById("peerCount");
const selfIdEl = document.getElementById("selfId");

// Audio / Media
let localStream; // MediaStream mit genau 1 Audio-Track
let micTrack;    // MediaStreamTrack (audio)
let audioUnlocked = false;

// Verbindungen
// Map: peerId -> { pc, audioEl, remoteStream, speaking }
const peers = new Map();

// ICE Server (STUN + optional TURN)
const iceServers = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    // Für Internet/NAT: Eigene TURN-Credentials ergänzen:
    { urls: "turn:192.168.178.175:3478?transport=udp", username: "testuser", credential: "testpass" },
    { urls: "turn:192.168.178.175:3478?transport=tcp", username: "testuser", credential: "testpass" },

];

async function ensureMedia() {
    if (localStream) return;
    try {
        localStream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1,
                sampleRate: 48000,
                sampleSize: 16,
            },
            video: false,
        });
        micTrack = localStream.getAudioTracks()[0];
        // Walkie-Talkie: standardmäßig stumm, nur bei PTT senden
        micTrack.enabled = false;
        setMicUI(false);
    } catch (err) {
        console.error("Mic Fehler:", err);
        alert("Mikrofonzugriff verweigert oder nicht verfügbar.");
    }
}

// --- UI-Update Mic Badge ---
function setMicUI(on) {
    micState.classList.toggle("on", on);
    micState.classList.toggle("off", !on);
    micState.textContent = on ? "Mic AN" : "Mic AUS";
}

// --- Mic steuern ---
function setTalking(on) {
    if (!micTrack) return;
    micTrack.enabled = !!on;
    setMicUI(!!on);
}

// --- Push-to-Talk Status ---
let pttHeld = false;

function handlePTTDown() {
    pttHeld = true;
    setTalking(true);
}

function handlePTTUp() {
    pttHeld = false;
    if (!lockTalk.checked) setTalking(false);
}

// Teilnehmerliste rendern
function renderPeers() {
    peerCountEl.textContent = String(peers.size);
    peersList.innerHTML = "";
    for (const [id, obj] of peers) {
        const li = document.createElement("li");
        const left = document.createElement("div");
        left.textContent = id;
        const right = document.createElement("div");
        right.className = "badge";
        right.textContent = obj.speaking ? "🔊 speaking" : "";
        li.append(left, right);
        peersList.append(li);
    }
}

// Einfache Sprachaktivitätsanzeige für Remote-Streams
function attachRemoteAnalyser(obj) {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const src = ctx.createMediaStreamSource(obj.remoteStream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
            analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) {
                const v = (data[i] - 128) / 128;
                sum += v * v;
            }
            const rms = Math.sqrt(sum / data.length);
            const speaking = rms > 0.04;
            if (obj.speaking !== speaking) {
                obj.speaking = speaking;
                renderPeers();
            }
            requestAnimationFrame(tick);
        };
        tick();
    } catch {
        // Ignorieren, falls AudioContext blockiert
    }
}

// PeerConnection anlegen
function createPeerConnection(peerId) {
    const pc = new RTCPeerConnection({ iceServers });

    // Lokalen Track hinzufügen (zunächst gemutet)
    if (micTrack) {
        pc.addTrack(micTrack, localStream);
    }

    // ICE-Kandidaten weitergeben
    pc.onicecandidate = (e) => {
        if (e.candidate) {
            socket.emit("relay-ice", { to: peerId, candidate: e.candidate });
        }
    };

    // Remote-Stream empfangen
    const remoteStream = new MediaStream();
    pc.ontrack = (e) => {
        e.streams[0].getTracks().forEach((t) => remoteStream.addTrack(t));
    };

    // Remote-Audio automatisch abspielen
    const audioEl = document.createElement("audio");
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.srcObject = remoteStream;
    document.body.appendChild(audioEl);

    const obj = { pc, audioEl, remoteStream, speaking: false };
    attachRemoteAnalyser(obj);
    peers.set(peerId, obj);
    renderPeers();
    return obj;
}

// Offer erstellen und senden
async function makeOffer(peerId) {
    const obj = peers.get(peerId) || createPeerConnection(peerId);
    const { pc } = obj;
    const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: false });
    await pc.setLocalDescription(offer);
    socket.emit("relay-offer", { to: peerId, description: pc.localDescription });
}

// Offer beantworten
async function answerOffer(from, description) {
    const obj = peers.get(from) || createPeerConnection(from);
    const { pc } = obj;
    await pc.setRemoteDescription(new RTCSessionDescription(description));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit("relay-answer", { to: from, description: pc.localDescription });
}

// Answer abschließen
async function finishAnswer(from, description) {
    const obj = peers.get(from);
    if (!obj) return;
    await obj.pc.setRemoteDescription(new RTCSessionDescription(description));
}

// ICE-Kandidat hinzufügen
async function addIce(from, candidate) {
    const obj = peers.get(from);
    if (!obj || !candidate) return;
    try {
        await obj.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch { }
}

// Peer aufräumen
function removePeer(id) {
    const obj = peers.get(id);
    if (!obj) return;
    try { obj.pc.close(); } catch { }
    try { obj.audioEl.remove(); } catch { }
    peers.delete(id);
    renderPeers();
}

/* =========================
   Event-Listener / Steuerung
   ========================= */

pttBtn.addEventListener("mousedown", handlePTTDown);
pttBtn.addEventListener("touchstart", (e) => { e.preventDefault(); handlePTTDown(); });
pttBtn.addEventListener("mouseup", handlePTTUp);
pttBtn.addEventListener("mouseleave", () => { if (pttHeld) handlePTTUp(); });
pttBtn.addEventListener("touchend", handlePTTUp);

lockTalk.addEventListener("change", () => {
    if (lockTalk.checked) setTalking(true);
    else if (!pttHeld) setTalking(false);
});

// Spacebar = PTT
window.addEventListener("keydown", (e) => {
    if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        handlePTTDown();
    }
});
window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
        e.preventDefault();
        handlePTTUp();
    }
});

// —— Audio Unlock ——
unlockBtn.addEventListener("click", async () => {
    await ensureMedia();
    audioUnlocked = true;
    unlockOverlay.classList.add("hidden");
});

// —— Socket.IO Events ——
socket.on("connect", async () => {
    selfIdEl.textContent = `ID: ${socket.id}`;
    await ensureMedia();
});

socket.on("peers", async (ids) => {
    // Neue Verbindungen als Caller initiieren
    for (const id of ids) {
        if (!peers.has(id)) {
            createPeerConnection(id);
            await makeOffer(id);
        }
    }
});

socket.on("offer", async ({ from, description }) => {
    await ensureMedia();
    await answerOffer(from, description);
});

socket.on("answer", async ({ from, description }) => {
    await finishAnswer(from, description);
});

socket.on("ice-candidate", async ({ from, candidate }) => {
    await addIce(from, candidate);
});

socket.on("peer-disconnected", ({ id }) => {
    removePeer(id);
});

// (Nur damit peerCount bei DOM-Änderungen „reagiert“ – eigentlich aktualisieren wir über renderPeers)
const observer = new MutationObserver(() => { });
observer.observe(peersList, { childList: true, subtree: true });

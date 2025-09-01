import express from "express";
import http from "http";
import { Server } from "socket.io";


const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" }
});


// Statische Dateien
app.use(express.static("public"));


// Einfache Lobby-Verwaltung (alle sind in einem Raum: "lobby")
const LOBBY = "lobby";


io.on("connection", (socket) => {
    // Beim Connect direkt der Lobby beitreten
    socket.join(LOBBY);


    // Liste aller anderen Teilnehmer (ohne dich) an den neuen schicken
    const room = io.sockets.adapter.rooms.get(LOBBY) || new Set();
    const others = [...room].filter((id) => id !== socket.id);
    socket.emit("peers", others);


    // Debug optional
    // console.log("join:", socket.id, "others:", others);


    // WebRTC Signalisierung durchreichen
    socket.on("relay-offer", (payload) => {
        const { to, description } = payload;
        io.to(to).emit("offer", { from: socket.id, description });
    });


    socket.on("relay-answer", (payload) => {
        const { to, description } = payload;
        io.to(to).emit("answer", { from: socket.id, description });
    });


    socket.on("relay-ice", (payload) => {
        const { to, candidate } = payload;
        io.to(to).emit("ice-candidate", { from: socket.id, candidate });
    });


    socket.on("disconnect", () => {
        io.to(LOBBY).emit("peer-disconnected", { id: socket.id });
    });
});


const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Walkie‑Talkie läuft auf http://localhost:${PORT}`));
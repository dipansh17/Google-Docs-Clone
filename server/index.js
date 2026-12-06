import { Server } from "socket.io";
import Connection from "./database/db.js";
import {
  getDocument,
  updateDocument,
} from "./controller/document-controller.js";

const PORT = process.env.PORT || 9000;
const SAVE_DEBOUNCE_MS = 1500;

Connection();

const io = new Server(PORT, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

// In-memory room state to preserve read/write contention and avoid stale DB reads
const documentRooms = new Map();

const getOrLoadRoom = async (documentId) => {
  if (documentRooms.has(documentId)) {
    return documentRooms.get(documentId);
  }
  const doc = await getDocument(documentId);
  const room = {
    data: doc ? doc.data : { ops: [] },
    clients: new Set(),
    dirty: false,
    saving: false,
    saveQueued: false,
    saveTimer: null,
  };
  documentRooms.set(documentId, room);
  return room;
};

const flushDocument = async (documentId) => {
  const room = documentRooms.get(documentId);
  if (!room || !room.dirty) return;

  if (room.saving) {
    room.saveQueued = true;
    return;
  }

  room.saving = true;
  room.dirty = false;
  const snapshot = room.data;

  try {
    await updateDocument(documentId, snapshot);
    io.to(documentId).emit("document-saved", { savedAt: Date.now() });
  } catch (error) {
    console.error(`Failed to save document ${documentId}:`, error);
    room.dirty = true;
  } finally {
    room.saving = false;
    if (room.saveQueued) {
      room.saveQueued = false;
      await flushDocument(documentId);
    } else if (room.clients.size === 0 && !room.dirty) {
      documentRooms.delete(documentId);
    }
  }
};

const scheduleSave = (documentId) => {
  const room = documentRooms.get(documentId);
  if (!room) return;
  if (room.saveTimer) {
    clearTimeout(room.saveTimer);
  }
  room.saveTimer = setTimeout(() => {
    room.saveTimer = null;
    flushDocument(documentId);
  }, SAVE_DEBOUNCE_MS);
};

io.on("connection", (socket) => {
  let currentDocId = null;

  const leaveCurrentRoom = async () => {
    if (!currentDocId) return;
    const docId = currentDocId;
    currentDocId = null;
    socket.leave(docId);

    const room = documentRooms.get(docId);
    if (!room) return;

    room.clients.delete(socket.id);
    io.to(docId).emit("room-users", room.clients.size);

    if (room.clients.size === 0) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      if (room.dirty) {
        await flushDocument(docId);
      } else if (!room.saving) {
        documentRooms.delete(docId);
      }
    }
  };

  socket.on("get-document", async (documentId) => {
    if (!documentId) return;
    if (currentDocId && currentDocId !== documentId) {
      await leaveCurrentRoom();
    }

    currentDocId = documentId;
    try {
      const room = await getOrLoadRoom(documentId);
      room.clients.add(socket.id);
      socket.join(documentId);
      socket.emit("load-document", room.data);
      io.to(documentId).emit("room-users", room.clients.size);
    } catch (error) {
      console.error(`Error loading document ${documentId}:`, error);
    }
  });

  socket.on("send-changes", (delta) => {
    if (!currentDocId) return;
    socket.broadcast.to(currentDocId).emit("recieve-changes", delta);
  });

  socket.on("save-document", (data) => {
    if (!currentDocId) return;
    const room = documentRooms.get(currentDocId);
    if (!room) return;
    room.data = data;
    room.dirty = true;
    scheduleSave(currentDocId);
  });

  socket.on("disconnect", () => {
    leaveCurrentRoom();
  });
});

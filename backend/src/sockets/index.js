import { Server } from "socket.io";
import jwt from "jsonwebtoken";

import prisma from "../config/prisma.js";
import { initCalls, registerCallHandlers, handleCallDisconnect } from "./calls.js";

let io;

// userId -> number of open connections (one user can have several tabs)
const onlineUsers = new Map();

export function initSocket(httpServer) {
  io = new Server(httpServer, {
    cors: { origin: process.env.CLIENT_URL || "http://localhost:5173" },
  });

  initCalls(io);

  // Runs once per connection: only logged-in users may connect
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) {
        return next(new Error("Authentication required"));
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.userId = decoded.userId;
      next();
    } catch {
      next(new Error("Invalid or expired token"));
    }
  });

  io.on("connection", (socket) => {
    const userId = socket.userId;

    // Each user gets a private room, so we can send events to one user
    socket.join(`user:${userId}`);
    console.log(`Socket connected: user ${userId}`);

    // Presence: count connections, announce only the first one
    const count = (onlineUsers.get(userId) || 0) + 1;
    onlineUsers.set(userId, count);
    if (count === 1) {
      io.emit("presence:online", { userId });
    }

    // Tell the new connection who is online right now
    socket.emit("presence:list", { userIds: [...onlineUsers.keys()] });

    registerCallHandlers(socket);
    // Typing: pass it on to the other members of the conversation
    socket.on("typing", async ({ conversationId, isTyping } = {}) => {
      try {
        const id = Number(conversationId);
        if (!Number.isInteger(id)) return;

        const members = await prisma.conversationMember.findMany({
          where: { conversationId: id },
          select: { userId: true },
        });
        const memberIds = members.map((m) => m.userId);

        // ignore typing events for conversations the user isn't in
        if (!memberIds.includes(userId)) return;

        emitToUsers(
          memberIds.filter((m) => m !== userId),
          "typing",
          { conversationId: id, userId, isTyping: !!isTyping },
        );
      } catch (error) {
        console.error("Typing event error:", error);
      }
    });

    socket.on("disconnect", () => {
      console.log(`Socket disconnected: user ${userId}`);
      handleCallDisconnect(socket);

      // Presence: announce only when the last connection closes
      const remaining = (onlineUsers.get(userId) || 1) - 1;
      if (remaining <= 0) {
        onlineUsers.delete(userId);
        io.emit("presence:offline", { userId });
      } else {
        onlineUsers.set(userId, remaining);
      }
    });
  });

  return io;
}

// Used by controllers to push an event to specific users
export function emitToUsers(userIds, event, payload) {
  if (!io) return;
  for (const id of userIds) {
    io.to(`user:${id}`).emit(event, payload);
  }
}
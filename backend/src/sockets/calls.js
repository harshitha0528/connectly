import crypto from "crypto";

import prisma from "../config/prisma.js";

const RING_TIMEOUT_MS = 45 * 1000; // how long a call rings before it counts as missed
const MAX_PARTICIPANTS = 4; // group calls connect everyone to everyone, so keep it small

// Calls live in memory only (like online status): a server restart ends them.
const calls = new Map(); // callId -> call
const callByConversation = new Map(); // conversationId -> callId (one call per chat)
const callOfUser = new Map(); // userId -> callId (one call at a time per person)

let io;

export function initCalls(server) {
  io = server;
}

const messageSelect = {
  id: true,
  content: true,
  conversationId: true,
  senderId: true,
  isEdited: true,
  deletedAt: true,
  type: true,
  createdAt: true,
  sender: { select: { id: true, name: true, avatarUrl: true } },
  attachments: {
    select: { id: true, originalName: true, mimeType: true, size: true },
  },
};

function responder(ack) {
  return typeof ack === "function" ? ack : () => {};
}

function emitToUser(userId, event, payload) {
  io.to(`user:${userId}`).emit(event, payload);
}

// sends to the exact browser tab each person joined the call from
function emitToParticipants(call, event, payload, exceptUserId) {
  for (const [userId, socketId] of call.participants) {
    if (userId !== exceptUserId) io.to(socketId).emit(event, payload);
  }
}

// tells every member of a group whether a call is running (drives the "Join" banner)
function broadcastCallState(call, active = true) {
  const state = active
    ? {
        conversationId: call.conversationId,
        active: true,
        callId: call.id,
        type: call.type,
        count: call.participants.size,
      }
    : { conversationId: call.conversationId, active: false };

  for (const id of call.memberIds) emitToUser(id, "call:state", state);
}

// saves a chat notice such as "CALL_ENDED|audio|93" and sends it live to every member
async function postCallMessage(call, content) {
  try {
    const [message] = await prisma.$transaction([
      prisma.message.create({
        data: {
          content,
          conversationId: call.conversationId,
          senderId: call.initiatorId,
          type: "SYSTEM",
        },
        select: messageSelect,
      }),
      prisma.conversation.update({
        where: { id: call.conversationId },
        data: { updatedAt: new Date() },
      }),
    ]);

    for (const id of call.memberIds) emitToUser(id, "message:new", message);
  } catch (error) {
    console.error("Call message error:", error);
  }
}

// reason: "ended" | "declined" | "missed"
function endCall(callId, reason) {
  const call = calls.get(callId);
  if (!call) return;

  clearTimeout(call.ringTimer);
  calls.delete(callId);
  callByConversation.delete(call.conversationId);
  for (const userId of call.participants.keys()) callOfUser.delete(userId);

  if (call.isGroup) broadcastCallState(call, false);
  // tell everyone who was in the call or still being rung
  const everyone = new Set([...call.participants.keys(), ...call.invited]);
  for (const userId of everyone) {
    emitToUser(userId, "call:ended", {
      callId,
      conversationId: call.conversationId,
      reason,
    });
  }

  // leave a note in the chat
  let note;
  if (reason === "ended" && call.answeredAt) {
    const seconds = Math.max(1, Math.round((Date.now() - call.answeredAt) / 1000));
    note = `CALL_ENDED|${call.type}|${seconds}`;
  } else if (reason === "declined") {
    note = `CALL_DECLINED|${call.type}`;
  } else {
    note = `CALL_MISSED|${call.type}`;
  }
  postCallMessage(call, note);
}

function leaveCall(call, userId) {
  call.participants.delete(userId);
  callOfUser.delete(userId);
  emitToParticipants(call, "call:participant-left", { callId: call.id, userId });
  if (call.isGroup) broadcastCallState(call);

  // nobody left, or the only person left is alone: the call is over
  if (call.participants.size === 0 || (call.answeredAt && call.participants.size === 1)) {
    endCall(call.id, call.answeredAt ? "ended" : "missed");
  }
}

export function registerCallHandlers(socket) {
  const userId = socket.userId;

  // ----- start a call -----
  socket.on("call:start", async ({ conversationId, type } = {}, ack) => {
    const reply = responder(ack);
    try {
      const convId = Number(conversationId);
      if (!Number.isInteger(convId) || !["audio", "video"].includes(type)) {
        return reply({ ok: false, error: "Invalid call request" });
      }

      if (callOfUser.has(userId)) {
        return reply({ ok: false, error: "You are already in a call", code: "BUSY" });
      }

      const existingId = callByConversation.get(convId);
      if (existingId) {
        return reply({
          ok: false,
          error: "A call is already in progress",
          code: "IN_PROGRESS",
          callId: existingId,
        });
      }

      const conversation = await prisma.conversation.findUnique({
        where: { id: convId },
        include: {
          members: {
            select: {
              userId: true,
              user: { select: { id: true, name: true, avatarUrl: true } },
            },
          },
        },
      });

      const me = conversation?.members.find((m) => m.userId === userId);
      if (!conversation || !me) {
        return reply({ ok: false, error: "You are not a member of this conversation" });
      }

      const memberIds = conversation.members.map((m) => m.userId);
      const others = memberIds.filter((id) => id !== userId);

      // who can actually be rung: online and not on another call
      const available = [];
      let someoneBusy = false;
      for (const id of others) {
        const online = (await io.in(`user:${id}`).fetchSockets()).length > 0;
        if (!online) continue;
        if (callOfUser.has(id)) {
          someoneBusy = true;
          continue;
        }
        available.push(id);
      }

      // things may have changed while we were checking
      if (callOfUser.has(userId) || callByConversation.has(convId)) {
        return reply({ ok: false, error: "A call is already in progress", code: "IN_PROGRESS" });
      }

      if (available.length === 0) {
        // leave a "missed call" note so they see it later
        postCallMessage(
          { conversationId: convId, initiatorId: userId, memberIds },
          `CALL_MISSED|${type}`,
        );
        return reply({
          ok: false,
          code: someoneBusy ? "BUSY" : "OFFLINE",
          error: conversation.isGroup
            ? "No one in this group is available right now"
            : someoneBusy
              ? "They are on another call"
              : "They are offline right now",
        });
      }

      const call = {
        id: crypto.randomUUID(),
        conversationId: convId,
        type,
        isGroup: conversation.isGroup,
        initiatorId: userId,
        memberIds,
        participants: new Map([[userId, socket.id]]), // userId -> socketId
        invited: new Set(available), // still ringing
        answeredAt: null,
        ringTimer: null,
      };

      calls.set(call.id, call);
      callByConversation.set(convId, call.id);
      callOfUser.set(userId, call.id);

      // after the ring time, unanswered invitations expire
      call.ringTimer = setTimeout(() => {
        const c = calls.get(call.id);
        if (!c) return;
        if (!c.answeredAt) return endCall(c.id, "missed");
        for (const id of c.invited) emitToUser(id, "call:handled", { callId: c.id });
        c.invited.clear();
      }, RING_TIMEOUT_MS);

      for (const id of available) {
        emitToUser(id, "call:incoming", {
          callId: call.id,
          conversationId: convId,
          type,
          isGroup: call.isGroup,
          groupName: conversation.name,
          from: me.user,
        });
      }

      if (call.isGroup) broadcastCallState(call);

      return reply({ ok: true, callId: call.id });
    } catch (error) {
      console.error("Call start error:", error);
      return reply({ ok: false, error: "Could not start the call" });
    }
  });

  // ----- answer / join a call -----
  socket.on("call:accept", ({ callId } = {}, ack) => {
    const reply = responder(ack);
    const call = calls.get(callId);

    if (!call) return reply({ ok: false, error: "This call has ended" });
    if (!call.memberIds.includes(userId)) {
      return reply({ ok: false, error: "You are not part of this conversation" });
    }
    if (call.participants.has(userId)) {
      return reply({ ok: false, error: "You are already in this call" });
    }
    if (callOfUser.has(userId)) {
      return reply({ ok: false, error: "You are already in another call" });
    }
    if (call.participants.size >= MAX_PARTICIPANTS) {
      return reply({ ok: false, error: "This call is full" });
    }

    const existing = [...call.participants.keys()];

    call.participants.set(userId, socket.id);
    callOfUser.set(userId, call.id);
    call.invited.delete(userId);
    if (!call.answeredAt) call.answeredAt = Date.now();

    // close the incoming-call popup in this person's other tabs
    socket.to(`user:${userId}`).emit("call:handled", { callId: call.id });

    emitToParticipants(call, "call:participant-joined", { callId: call.id, userId }, userId);
    if (call.isGroup) broadcastCallState(call);

    // the person who joins starts the connection to everyone already here
    return reply({
      ok: true,
      callId: call.id,
      type: call.type,
      conversationId: call.conversationId,
      participantIds: existing,
    });
  });

  // ----- decline an incoming call -----
  socket.on("call:decline", ({ callId } = {}) => {
    const call = calls.get(callId);
    if (!call || !call.invited.has(userId)) return;

    call.invited.delete(userId);
    socket.to(`user:${userId}`).emit("call:handled", { callId });

    if (!call.isGroup) return endCall(callId, "declined");

    emitToParticipants(call, "call:declined", { callId, userId });
    if (call.invited.size === 0 && !call.answeredAt) endCall(callId, "declined");
  });

  // ----- is a call running in this conversation? (used when opening a chat) -----
  socket.on("call:active", ({ conversationId } = {}, ack) => {
    const reply = responder(ack);
    const callId = callByConversation.get(Number(conversationId));
    const call = callId && calls.get(callId);

    if (!call || !call.memberIds.includes(userId)) {
      return reply({ ok: true, active: false });
    }

    return reply({
      ok: true,
      active: true,
      callId: call.id,
      type: call.type,
      count: call.participants.size,
    });
  });
  
  // ----- hang up (or cancel while it is still ringing) -----
  socket.on("call:leave", ({ callId } = {}) => {
    const call = calls.get(callId);
    if (!call || call.participants.get(userId) !== socket.id) return;
    leaveCall(call, userId);
  });

  // ----- pass connection details between two people in the call -----
  socket.on("call:signal", ({ callId, to, data } = {}) => {
    const call = calls.get(callId);
    if (!call || call.participants.get(userId) !== socket.id) return;
    if (!data || typeof data !== "object") return;

    const targetSocket = call.participants.get(Number(to));
    if (!targetSocket) return;

    io.to(targetSocket).emit("call:signal", { callId, from: userId, data });
  });

  // ----- mute / camera changes, so others can show an icon -----
  socket.on("call:media", ({ callId, audio, video, screen } = {}) => {
    const call = calls.get(callId);
    if (!call || call.participants.get(userId) !== socket.id) return;

    emitToParticipants(
      call,
      "call:media",
      { callId, userId, audio: !!audio, video: !!video, screen: !!screen },
      userId,
    );
  });
}

// closing the tab or losing the connection counts as hanging up
export function handleCallDisconnect(socket) {
  const callId = callOfUser.get(socket.userId);
  const call = callId && calls.get(callId);
  if (call && call.participants.get(socket.userId) === socket.id) {
    leaveCall(call, socket.userId);
  }
}
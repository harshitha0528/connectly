import prisma from "../config/prisma.js";
import { emitToUsers } from "../sockets/index.js";
import { removeStoredFile } from "../config/uploads.js";

const reactionSelect = {
  emoji: true,
  user: { select: { id: true, name: true } },
};

const messageSelect = {
  id: true,
  content: true,
  conversationId: true,
  senderId: true,
  isEdited: true,
  deletedAt: true,
  type: true,
  replyToId: true,
  replyTo: {
    select: {
      id: true,
      content: true,
      senderId: true,
      deletedAt: true,
      sender: { select: { id: true, name: true } },
      attachments: { select: { id: true, mimeType: true }, take: 1 },
    },
  },
  createdAt: true,
  sender: { select: { id: true, name: true, avatarUrl: true } },
  attachments: {
    select: { id: true, originalName: true, mimeType: true, size: true },
  },
  reactions: { select: reactionSelect, orderBy: { createdAt: "asc" } },
};

// Returns true if the user belongs to the conversation
async function isMember(conversationId, userId) {
  const member = await prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
  });
  return !!member;
}

// Ids of everyone in the conversation, used to know who to notify
async function getMemberIds(conversationId) {
  const members = await prisma.conversationMember.findMany({
    where: { conversationId },
    select: { userId: true },
  });
  return members.map((m) => m.userId);
}

// multer reads filenames as latin1, so convert back to proper UTF-8
function fixFileName(name) {
  return Buffer.from(name, "latin1").toString("utf8").slice(0, 200);
}

export const getMessages = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);

    if (!Number.isInteger(conversationId)) {
      return res.status(400).json({ message: "Invalid conversation id" });
    }

    if (!(await isMember(conversationId, userId))) {
      return res
        .status(403)
        .json({ message: "You are not a member of this conversation" });
    }

    const limit = Math.min(Number(req.query.limit) || 30, 100);
    const before = Number(req.query.before);

    const messages = await prisma.message.findMany({
      where: {
        conversationId,
        ...(Number.isInteger(before) && { id: { lt: before } }),
      },
      select: messageSelect,
      orderBy: { id: "desc" },
      take: limit,
    });

    // newest-first from the database, so reverse to oldest-first for display
    messages.reverse();

    // never send the text of deleted messages
    for (const m of messages) {
      if (m.deletedAt) {
        m.content = "";
        m.reactions = [];
      }
    }

    // when the other person last read this chat (used for the ✓✓ ticks)
    const other = await prisma.conversationMember.findFirst({
      where: { conversationId, userId: { not: userId } },
      select: { lastReadAt: true },
    });

    return res.status(200).json({
      message: "Messages fetched successfully",
      messages,
      hasMore: messages.length === limit,
      otherLastReadAt: other?.lastReadAt ?? null,
    });
  } catch (error) {
    console.error("Get messages error:", error);
    return res.status(500).json({
      message: "Something went wrong while fetching messages",
    });
  }
};

export const sendMessage = async (req, res) => {
  const file = req.file; // set by multer when a file was uploaded
  let saved = false;

  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);
    const content =
      typeof req.body?.content === "string" ? req.body.content.trim() : "";

    if (!Number.isInteger(conversationId)) {
      if (file) await removeStoredFile(file.filename);
      return res.status(400).json({ message: "Invalid conversation id" });
    }

    if (!content && !file) {
      return res.status(400).json({ message: "Message cannot be empty" });
    }

    if (content.length > 2000) {
      if (file) await removeStoredFile(file.filename);
      return res
        .status(400)
        .json({ message: "Message is too long (max 2000 characters)" });
    }

    if (!(await isMember(conversationId, userId))) {
      if (file) await removeStoredFile(file.filename);
      return res
        .status(403)
        .json({ message: "You are not a member of this conversation" });
    }

    // optional: the message being replied to
    let replyToId = null;
    const rawReply = req.body?.replyToId;
    if (rawReply !== undefined && rawReply !== null && rawReply !== "") {
      replyToId = Number(rawReply);
      const target = Number.isInteger(replyToId)
        ? await prisma.message.findUnique({ where: { id: replyToId } })
        : null;

      if (!target || target.conversationId !== conversationId) {
        if (file) await removeStoredFile(file.filename);
        return res
          .status(400)
          .json({ message: "The message you are replying to was not found" });
      }

      if (target.deletedAt || target.type === "SYSTEM") {
        if (file) await removeStoredFile(file.filename);
        return res
          .status(400)
          .json({ message: "You cannot reply to this message" });
      }
    }

    const [message] = await prisma.$transaction([
      prisma.message.create({
        data: {
          content,
          conversationId,
          senderId: userId,
          ...(replyToId && { replyToId }),
          ...(file && {
            attachments: {
              create: {
                originalName: fixFileName(file.originalname),
                storedName: file.filename,
                mimeType: file.mimetype,
                size: file.size,
              },
            },
          }),
        },
        select: messageSelect,
      }),
      // bump the conversation so it can be sorted by latest activity
      prisma.conversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      }),
    ]);
    saved = true;

    emitToUsers(await getMemberIds(conversationId), "message:new", message);

    return res.status(201).json({
      message: "Message sent",
      data: message,
    });
  } catch (error) {
    // if nothing was saved, don't leave an orphan file on disk
    if (file && !saved) await removeStoredFile(file.filename);
    console.error("Send message error:", error);
    return res.status(500).json({
      message: "Something went wrong while sending the message",
    });
  }
};

const EDIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

export const editMessage = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);
    const messageId = Number(req.params.messageId);
    const content =
      typeof req.body.content === "string" ? req.body.content.trim() : "";

    if (!Number.isInteger(conversationId) || !Number.isInteger(messageId)) {
      return res.status(400).json({ message: "Invalid conversation or message id" });
    }

    if (!content) {
      return res.status(400).json({ message: "Message cannot be empty" });
    }

    if (content.length > 2000) {
      return res
        .status(400)
        .json({ message: "Message is too long (max 2000 characters)" });
    }

    const existing = await prisma.message.findUnique({
      where: { id: messageId },
    });

    if (!existing || existing.conversationId !== conversationId) {
      return res.status(404).json({ message: "Message not found" });
    }

    if (existing.type === "SYSTEM") {
      return res
        .status(403)
        .json({ message: "System messages cannot be changed" });
    }

    if (existing.deletedAt) {
      return res
        .status(400)
        .json({ message: "Deleted messages cannot be edited" });
    }

    if (existing.senderId !== userId) {
      return res
        .status(403)
        .json({ message: "You can only edit your own messages" });
    }

    const age = Date.now() - new Date(existing.createdAt).getTime();
    if (age > EDIT_WINDOW_MS) {
      return res
        .status(403)
        .json({ message: "Messages can only be edited within 15 minutes of sending" });
    }

    const updated = await prisma.message.update({
      where: { id: messageId },
      data: { content, isEdited: true },
      select: messageSelect,
    });

    emitToUsers(await getMemberIds(conversationId), "message:updated", updated);

    return res.status(200).json({
      message: "Message updated",
      data: updated,
    });
  } catch (error) {
    console.error("Edit message error:", error);
    return res.status(500).json({
      message: "Something went wrong while editing the message",
    });
  }
};

export const deleteMessage = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);
    const messageId = Number(req.params.messageId);

    if (!Number.isInteger(conversationId) || !Number.isInteger(messageId)) {
      return res.status(400).json({ message: "Invalid conversation or message id" });
    }

    const existing = await prisma.message.findUnique({
      where: { id: messageId },
      include: { attachments: true },
    });

    if (!existing || existing.conversationId !== conversationId) {
      return res.status(404).json({ message: "Message not found" });
    }

    if (existing.type === "SYSTEM") {
      return res
        .status(403)
        .json({ message: "System messages cannot be changed" });
    }
    
    if (existing.senderId !== userId) {
      return res
        .status(403)
        .json({ message: "You can only delete your own messages" });
    }

    // already deleted: nothing more to do
    if (existing.deletedAt) {
      return res.status(200).json({
        message: "Message already deleted",
        data: { ...existing, content: "", attachments: [] },
      });
    }

    // clear the text, mark it deleted and drop its file records together
    const [, , deleted] = await prisma.$transaction([
      prisma.attachment.deleteMany({ where: { messageId } }),
      prisma.reaction.deleteMany({ where: { messageId } }),
      prisma.message.update({
        where: { id: messageId },
        data: { content: "", deletedAt: new Date() },
        select: messageSelect,
      }),
    ]);

    // then remove the actual files from disk
    await Promise.all(
      existing.attachments.map((a) => removeStoredFile(a.storedName)),
    );

    emitToUsers(await getMemberIds(conversationId), "message:updated", deleted);

    return res.status(200).json({
      message: "Message deleted",
      data: deleted,
    });
  } catch (error) {
    console.error("Delete message error:", error);
    return res.status(500).json({
      message: "Something went wrong while deleting the message",
    });
  }
};

const ALLOWED_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

// accepts an emoji with or without its invisible variation selector
function canonicalEmoji(value) {
  if (typeof value !== "string") return null;
  const strip = (s) => s.replace(/\uFE0F/g, "");
  return ALLOWED_REACTIONS.find((e) => strip(e) === strip(value)) ?? null;
}

// returns an error object, or null when the user may react to this message
async function checkReactable(conversationId, messageId, userId) {
  if (!Number.isInteger(conversationId) || !Number.isInteger(messageId)) {
    return { status: 400, message: "Invalid conversation or message id" };
  }

  if (!(await isMember(conversationId, userId))) {
    return { status: 403, message: "You are not a member of this conversation" };
  }

  const message = await prisma.message.findUnique({ where: { id: messageId } });

  if (!message || message.conversationId !== conversationId) {
    return { status: 404, message: "Message not found" };
  }

  if (message.deletedAt || message.type === "SYSTEM") {
    return { status: 400, message: "You cannot react to this message" };
  }

  return null;
}

// sends the full list of reactions for one message to every member
async function broadcastReactions(conversationId, messageId) {
  const reactions = await prisma.reaction.findMany({
    where: { messageId },
    select: reactionSelect,
    orderBy: { createdAt: "asc" },
  });

  emitToUsers(await getMemberIds(conversationId), "message:reactions", {
    conversationId,
    messageId,
    reactions,
  });

  return reactions;
}

export const setReaction = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);
    const messageId = Number(req.params.messageId);

    const emoji = canonicalEmoji(req.body?.emoji);
    if (!emoji) {
      return res
        .status(400)
        .json({ message: "Choose one of the available reactions" });
    }

    const problem = await checkReactable(conversationId, messageId, userId);
    if (problem) return res.status(problem.status).json({ message: problem.message });

    // one reaction per person per message: a new emoji replaces the old one
    await prisma.reaction.upsert({
      where: { messageId_userId: { messageId, userId } },
      update: { emoji, createdAt: new Date() },
      create: { messageId, userId, emoji },
    });

    const reactions = await broadcastReactions(conversationId, messageId);

    return res.status(200).json({ message: "Reaction saved", reactions });
  } catch (error) {
    console.error("Set reaction error:", error);
    return res.status(500).json({
      message: "Something went wrong while saving your reaction",
    });
  }
};

export const removeReaction = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);
    const messageId = Number(req.params.messageId);

    const problem = await checkReactable(conversationId, messageId, userId);
    if (problem) return res.status(problem.status).json({ message: problem.message });

    await prisma.reaction.deleteMany({ where: { messageId, userId } });

    const reactions = await broadcastReactions(conversationId, messageId);

    return res.status(200).json({ message: "Reaction removed", reactions });
  } catch (error) {
    console.error("Remove reaction error:", error);
    return res.status(500).json({
      message: "Something went wrong while removing your reaction",
    });
  }
};
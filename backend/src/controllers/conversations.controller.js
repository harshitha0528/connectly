import prisma from "../config/prisma.js";
import { emitToUsers } from "../sockets/index.js";

const userSelect = { id: true, name: true, avatarUrl: true };

// Group details in the shape the frontend uses
function groupInfo(conversation, userId) {
  const me = conversation.members.find((m) => m.userId === userId);
  return {
    name: conversation.name,
    avatarUrl: conversation.avatarUrl,
    members: conversation.members.map((m) => ({ ...m.user, role: m.role })),
    myRole: me?.role ?? null,
  };
}

export const createOrGetConversation = async (req, res) => {
  try {
    const currentUserId = req.user.userId;
    const otherUserId = Number(req.body.userId);

    if (!Number.isInteger(otherUserId)) {
      return res.status(400).json({ message: "A valid userId is required" });
    }

    if (otherUserId === currentUserId) {
      return res
        .status(400)
        .json({ message: "You cannot start a conversation with yourself" });
    }

    const otherUser = await prisma.user.findUnique({
      where: { id: otherUserId },
      select: userSelect,
    });

    if (!otherUser) {
      return res.status(404).json({ message: "User not found" });
    }

    // Look for an existing one-to-one conversation with both users in it
    let conversation = await prisma.conversation.findFirst({
      where: {
        isGroup: false,
        AND: [
          { members: { some: { userId: currentUserId } } },
          { members: { some: { userId: otherUserId } } },
        ],
      },
    });

    let created = false;

    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: {
          isGroup: false,
          members: {
            create: [{ userId: currentUserId }, { userId: otherUserId }],
          },
        },
      });
      created = true;
    }

    return res.status(created ? 201 : 200).json({
      message: created ? "Conversation created" : "Conversation already exists",
      conversation: {
        id: conversation.id,
        isGroup: conversation.isGroup,
        otherUser,
      },
    });
  } catch (error) {
    console.error("Create conversation error:", error);
    return res.status(500).json({
      message: "Something went wrong while creating the conversation",
    });
  }
};

export const createGroup = async (req, res) => {
  try {
    const currentUserId = req.user.userId;
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";

    if (!name) {
      return res.status(400).json({ message: "Group name is required" });
    }

    if (name.length > 50) {
      return res
        .status(400)
        .json({ message: "Group name is too long (max 50 characters)" });
    }

    if (!Array.isArray(req.body.memberIds)) {
      return res
        .status(400)
        .json({ message: "memberIds must be a list of user ids" });
    }

    // remove duplicates and the creator (added automatically as admin)
    const memberIds = [...new Set(req.body.memberIds.map(Number))].filter(
      (id) => id !== currentUserId,
    );

    if (memberIds.some((id) => !Number.isInteger(id))) {
      return res.status(400).json({ message: "Invalid user id in memberIds" });
    }

    if (memberIds.length < 1) {
      return res.status(400).json({ message: "Add at least one other member" });
    }

    if (memberIds.length > 49) {
      return res
        .status(400)
        .json({ message: "A group can have at most 50 members" });
    }

    const found = await prisma.user.count({ where: { id: { in: memberIds } } });
    if (found !== memberIds.length) {
      return res
        .status(400)
        .json({ message: "One or more selected users do not exist" });
    }

    const conversation = await prisma.conversation.create({
      data: {
        isGroup: true,
        name,
        members: {
          create: [
            { userId: currentUserId, role: "ADMIN" },
            ...memberIds.map((userId) => ({ userId })),
          ],
        },
      },
      include: { members: { include: { user: { select: userSelect } } } },
    });

    // tell everyone so the group appears in their list instantly
    emitToUsers([currentUserId, ...memberIds], "conversation:new", {
      conversationId: conversation.id,
    });

    return res.status(201).json({
      message: "Group created",
      conversation: {
        id: conversation.id,
        isGroup: true,
        ...groupInfo(conversation, currentUserId),
        createdAt: conversation.createdAt,
        lastMessage: null,
        unreadCount: 0,
      },
    });
  } catch (error) {
    console.error("Create group error:", error);
    return res.status(500).json({
      message: "Something went wrong while creating the group",
    });
  }
};

export const getConversations = async (req, res) => {
  try {
    const userId = req.user.userId;

    const conversations = await prisma.conversation.findMany({
      where: { members: { some: { userId } } },
      include: {
        members: { include: { user: { select: userSelect } } },
        messages: {
          orderBy: { id: "desc" },
          take: 1,
          select: {
            id: true,
            content: true,
            senderId: true,
            createdAt: true,
            deletedAt: true,
            type: true,
            sender: { select: { id: true, name: true } },
          },
        },
      },
    });

    // hide one-to-one chats that were opened but never used (groups always show)
    const visible = conversations.filter(
      (c) => c.isGroup || c.messages.length > 0,
    );

    const result = await Promise.all(
      visible.map(async (c) => {
        const me = c.members.find((m) => m.userId === userId);
        const last = c.messages[0] ?? null;

        const unreadCount = await prisma.message.count({
          where: {
            conversationId: c.id,
            senderId: { not: userId },
            deletedAt: null,
            ...(me?.lastReadAt && { createdAt: { gt: me.lastReadAt } }),
          },
        });

        return {
          id: c.id,
          isGroup: c.isGroup,
          ...(c.isGroup
            ? groupInfo(c, userId)
            : {
                otherUser:
                  c.members.find((m) => m.userId !== userId)?.user ?? null,
              }),
          createdAt: c.createdAt,
          lastMessage: last
            ? {
                id: last.id,
                content: last.deletedAt ? "" : last.content,
                senderId: last.senderId,
                senderName: last.sender.name,
                type: last.type,
                createdAt: last.createdAt,
                deletedAt: last.deletedAt,
              }
            : null,
          unreadCount,
        };
      }),
    );

    // newest activity first
    result.sort(
      (a, b) =>
        new Date(b.lastMessage?.createdAt ?? b.createdAt) -
        new Date(a.lastMessage?.createdAt ?? a.createdAt),
    );

    return res.status(200).json({
      message: "Conversations fetched successfully",
      conversations: result,
    });
  } catch (error) {
    console.error("Get conversations error:", error);
    return res.status(500).json({
      message: "Something went wrong while fetching conversations",
    });
  }
};

export const markAsRead = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);

    if (!Number.isInteger(conversationId)) {
      return res.status(400).json({ message: "Invalid conversation id" });
    }

    const member = await prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
    });

    if (!member) {
      return res
        .status(403)
        .json({ message: "You are not a member of this conversation" });
    }

    const updated = await prisma.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId } },
      data: { lastReadAt: new Date() },
      select: { lastReadAt: true },
    });

    // tell the other members so their ticks update instantly
    const others = await prisma.conversationMember.findMany({
      where: { conversationId, userId: { not: userId } },
      select: { userId: true },
    });
    emitToUsers(
      others.map((m) => m.userId),
      "conversation:read",
      { conversationId, userId, lastReadAt: updated.lastReadAt },
    );

    return res.status(200).json({
      message: "Conversation marked as read",
      lastReadAt: updated.lastReadAt,
    });
  } catch (error) {
    console.error("Mark as read error:", error);
    return res.status(500).json({
      message: "Something went wrong while marking the conversation as read",
    });
  }
};
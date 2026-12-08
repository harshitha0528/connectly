import prisma from "../config/prisma.js";
import path from "path";

import { emitToUsers } from "../sockets/index.js";
import { storedFilePath, removeStoredFile } from "../config/uploads.js";

const userSelect = { id: true, name: true, avatarUrl: true };
const MAX_MEMBERS = 50;

// Loads a group and checks that the caller belongs to it
async function loadGroup(conversationId, userId) {
  const group = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      members: {
        orderBy: { joinedAt: "asc" },
        include: { user: { select: userSelect } },
      },
    },
  });

  if (!group || !group.isGroup) {
    return { error: { status: 404, message: "Group not found" } };
  }

  const me = group.members.find((m) => m.userId === userId);
  if (!me) {
    return {
      error: { status: 403, message: "You are not a member of this group" },
    };
  }

  return { group, me };
}

export const addMembers = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);

    if (!Number.isInteger(conversationId)) {
      return res.status(400).json({ message: "Invalid group id" });
    }

    if (!Array.isArray(req.body.userIds)) {
      return res
        .status(400)
        .json({ message: "userIds must be a list of user ids" });
    }

    const { group, me, error } = await loadGroup(conversationId, userId);
    if (error) return res.status(error.status).json({ message: error.message });

    if (me.role !== "ADMIN") {
      return res
        .status(403)
        .json({ message: "Only group admins can add members" });
    }

    const requested = [...new Set(req.body.userIds.map(Number))];
    if (requested.some((id) => !Number.isInteger(id))) {
      return res.status(400).json({ message: "Invalid user id in userIds" });
    }

    const existingIds = group.members.map((m) => m.userId);
    const toAdd = requested.filter((id) => !existingIds.includes(id));

    if (toAdd.length === 0) {
      return res
        .status(400)
        .json({ message: "Those users are already in the group" });
    }

    if (existingIds.length + toAdd.length > MAX_MEMBERS) {
      return res
        .status(400)
        .json({ message: "A group can have at most 50 members" });
    }

    const found = await prisma.user.count({ where: { id: { in: toAdd } } });
    if (found !== toAdd.length) {
      return res
        .status(400)
        .json({ message: "One or more selected users do not exist" });
    }

    // lastReadAt = now, so old messages don't show up as unread for new members
    await prisma.conversationMember.createMany({
      data: toAdd.map((id) => ({
        conversationId,
        userId: id,
        lastReadAt: new Date(),
      })),
    });

    const members = await prisma.conversationMember.findMany({
      where: { conversationId },
      orderBy: { joinedAt: "asc" },
      include: { user: { select: userSelect } },
    });

    emitToUsers(toAdd, "conversation:new", { conversationId });
    emitToUsers(existingIds, "conversation:updated", { conversationId });

    return res.status(200).json({
      message: "Members added",
      members: members.map((m) => ({ ...m.user, role: m.role })),
    });
  } catch (error) {
    console.error("Add members error:", error);
    return res.status(500).json({
      message: "Something went wrong while adding members",
    });
  }
};

export const removeMember = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);
    const targetId = Number(req.params.userId);

    if (!Number.isInteger(conversationId) || !Number.isInteger(targetId)) {
      return res.status(400).json({ message: "Invalid group or user id" });
    }

    const { group, me, error } = await loadGroup(conversationId, userId);
    if (error) return res.status(error.status).json({ message: error.message });

    if (me.role !== "ADMIN") {
      return res
        .status(403)
        .json({ message: "Only group admins can remove members" });
    }

    if (targetId === userId) {
      return res
        .status(400)
        .json({ message: "Use leave to exit the group yourself" });
    }

    const target = group.members.find((m) => m.userId === targetId);
    if (!target) {
      return res
        .status(404)
        .json({ message: "That user is not in this group" });
    }

    if (target.role === "ADMIN") {
      return res
        .status(403)
        .json({ message: "Admins cannot be removed from the group" });
    }

    await prisma.conversationMember.delete({
      where: { conversationId_userId: { conversationId, userId: targetId } },
    });

    const remainingIds = group.members
      .map((m) => m.userId)
      .filter((id) => id !== targetId);

    emitToUsers([targetId], "conversation:removed", { conversationId });
    emitToUsers(remainingIds, "conversation:updated", { conversationId });

    return res.status(200).json({ message: "Member removed" });
  } catch (error) {
    console.error("Remove member error:", error);
    return res.status(500).json({
      message: "Something went wrong while removing the member",
    });
  }
};

export const leaveGroup = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);

    if (!Number.isInteger(conversationId)) {
      return res.status(400).json({ message: "Invalid group id" });
    }

    const { group, me, error } = await loadGroup(conversationId, userId);
    if (error) return res.status(error.status).json({ message: error.message });

    const others = group.members.filter((m) => m.userId !== userId);

    // last person leaving: delete the whole group (messages go with it)
    if (others.length === 0) {
      await prisma.conversation.delete({ where: { id: conversationId } });
      emitToUsers([userId], "conversation:removed", { conversationId });
      return res.status(200).json({ message: "You left the group" });
    }

    // last admin leaving: promote the longest-standing remaining member
    const needsNewAdmin =
      me.role === "ADMIN" && !others.some((m) => m.role === "ADMIN");

    await prisma.$transaction([
      ...(needsNewAdmin
        ? [
            prisma.conversationMember.update({
              where: {
                conversationId_userId: { conversationId, userId: others[0].userId },
              },
              data: { role: "ADMIN" },
            }),
          ]
        : []),
      prisma.conversationMember.delete({
        where: { conversationId_userId: { conversationId, userId } },
      }),
    ]);

    emitToUsers([userId], "conversation:removed", { conversationId });
    emitToUsers(
      others.map((m) => m.userId),
      "conversation:updated",
      { conversationId },
    );

    return res.status(200).json({ message: "You left the group" });
  } catch (error) {
    console.error("Leave group error:", error);
    return res.status(500).json({
      message: "Something went wrong while leaving the group",
    });
  }
};

const MIME_BY_EXTENSION = {
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

// tell every member so the chat list and header update instantly
async function notifyGroupChange(conversationId) {
  const members = await prisma.conversationMember.findMany({
    where: { conversationId },
    select: { userId: true },
  });
  emitToUsers(
    members.map((m) => m.userId),
    "conversation:updated",
    { conversationId },
  );
}

const systemMessageSelect = {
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

// saves a notice like "X changed the group icon" and sends it live to every member
async function postSystemMessage(conversationId, actorId, content) {
  try {
    const [message] = await prisma.$transaction([
      prisma.message.create({
        data: { content, conversationId, senderId: actorId, type: "SYSTEM" },
        select: systemMessageSelect,
      }),
      prisma.conversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      }),
    ]);

    const members = await prisma.conversationMember.findMany({
      where: { conversationId },
      select: { userId: true },
    });
    emitToUsers(
      members.map((m) => m.userId),
      "message:new",
      message,
    );
  } catch (error) {
    // the change itself already succeeded, so don't fail the request over a notice
    console.error("System message error:", error);
  }
}

export const renameGroup = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";

    if (!Number.isInteger(conversationId)) {
      return res.status(400).json({ message: "Invalid group id" });
    }

    if (!name) {
      return res.status(400).json({ message: "Group name is required" });
    }

    if (name.length > 50) {
      return res
        .status(400)
        .json({ message: "Group name is too long (max 50 characters)" });
    }

    const { group, me, error } = await loadGroup(conversationId, userId);
    if (error) return res.status(error.status).json({ message: error.message });

    if (me.role !== "ADMIN") {
      return res
        .status(403)
        .json({ message: "Only group admins can change the group" });
    }

    // nothing to do if the name is the same
    if (name === group.name) {
      return res.status(200).json({ message: "Group renamed", name });
    }

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { name },
    });

    await postSystemMessage(conversationId, userId, `GROUP_RENAMED|${name}`);
    await notifyGroupChange(conversationId);

    return res.status(200).json({ message: "Group renamed", name });
  } catch (error) {
    console.error("Rename group error:", error);
    return res.status(500).json({
      message: "Something went wrong while renaming the group",
    });
  }
};

export const setGroupAvatar = async (req, res) => {
  const file = req.file;
  let saved = false;

  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);

    if (!Number.isInteger(conversationId)) {
      if (file) await removeStoredFile(file.filename);
      return res.status(400).json({ message: "Invalid group id" });
    }

    const { group, me, error } = await loadGroup(conversationId, userId);
    if (error) {
      if (file) await removeStoredFile(file.filename);
      return res.status(error.status).json({ message: error.message });
    }

    if (me.role !== "ADMIN") {
      if (file) await removeStoredFile(file.filename);
      return res
        .status(403)
        .json({ message: "Only group admins can change the group" });
    }

    if (!file) {
      return res.status(400).json({ message: "Choose a picture to upload" });
    }

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { avatarUrl: file.filename },
    });
    saved = true;

    // the old picture is no longer needed
    if (group.avatarUrl) await removeStoredFile(group.avatarUrl);

    await postSystemMessage(conversationId, userId, "GROUP_ICON_CHANGED");
    await notifyGroupChange(conversationId);

    return res.status(200).json({
      message: "Group picture updated",
      avatarUrl: file.filename,
    });
  } catch (error) {
    if (file && !saved) await removeStoredFile(file.filename);
    console.error("Set group avatar error:", error);
    return res.status(500).json({
      message: "Something went wrong while saving the group picture",
    });
  }
};

export const removeGroupAvatar = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);

    if (!Number.isInteger(conversationId)) {
      return res.status(400).json({ message: "Invalid group id" });
    }

    const { group, me, error } = await loadGroup(conversationId, userId);
    if (error) return res.status(error.status).json({ message: error.message });

    if (me.role !== "ADMIN") {
      return res
        .status(403)
        .json({ message: "Only group admins can change the group" });
    }

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { avatarUrl: null },
    });

    if (group.avatarUrl) await removeStoredFile(group.avatarUrl);

    await postSystemMessage(conversationId, userId, "GROUP_ICON_REMOVED");
    await notifyGroupChange(conversationId);

    return res.status(200).json({ message: "Group picture removed" });
  } catch (error) {
    console.error("Remove group avatar error:", error);
    return res.status(500).json({
      message: "Something went wrong while removing the group picture",
    });
  }
};

// only members of the group may view its picture
export const getGroupAvatar = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);

    if (!Number.isInteger(conversationId)) {
      return res.status(400).json({ message: "Invalid group id" });
    }

    const { group, error } = await loadGroup(conversationId, userId);
    if (error) return res.status(error.status).json({ message: error.message });

    if (!group.avatarUrl) {
      return res.status(404).json({ message: "No picture" });
    }

    const type = MIME_BY_EXTENSION[path.extname(group.avatarUrl).toLowerCase()];
    if (!type) {
      return res.status(404).json({ message: "No picture" });
    }

    res.sendFile(
      storedFilePath(group.avatarUrl),
      {
        headers: {
          "Content-Type": type,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-cache",
        },
      },
      (err) => {
        if (err && !res.headersSent) {
          res.status(404).json({ message: "No picture" });
        }
      },
    );
  } catch (error) {
    console.error("Get group avatar error:", error);
    if (!res.headersSent) {
      res.status(500).json({ message: "Something went wrong" });
    }
  }
};
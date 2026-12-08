import path from "path";

import prisma from "../config/prisma.js";
import { storedFilePath, removeStoredFile } from "../config/uploads.js";
import { emitToUsers } from "../sockets/index.js";

const profileSelect = { id: true, name: true, email: true, avatarUrl: true };

// tell everyone who shares a conversation with this user (and their other tabs)
async function notifyProfileChange(user) {
  try {
    const rows = await prisma.conversationMember.findMany({
      where: { conversation: { members: { some: { userId: user.id } } } },
      select: { userId: true },
    });
    const ids = [...new Set([user.id, ...rows.map((r) => r.userId)])];
    emitToUsers(ids, "user:updated", {
      id: user.id,
      name: user.name,
      avatarUrl: user.avatarUrl,
    });
  } catch (error) {
    console.error("Profile notification error:", error);
  }
}

const MIME_BY_EXTENSION = {
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

export const getUsers = async (req, res) => {
  try {
    const currentUserId = req.user.userId;
    const search = req.query.search?.trim();

    const users = await prisma.user.findMany({
      where: {
        id: { not: currentUserId },
        ...(search && {
          name: { contains: search, mode: "insensitive" },
        }),
      },
      select: {
        id: true,
        name: true,
        avatarUrl: true,
      },
      orderBy: { name: "asc" },
    });

    return res.status(200).json({
      message: "Users fetched successfully",
      users,
    });
  } catch (error) {
    console.error("Get users error:", error);
    return res.status(500).json({
      message: "Something went wrong while fetching users",
    });
  }
};

export const updateProfile = async (req, res) => {
  try {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";

    if (name.length < 2 || name.length > 50) {
      return res.status(400).json({
        message: "Name must be between 2 and 50 characters",
      });
    }

    const user = await prisma.user.update({
      where: { id: req.user.userId },
      data: { name },
      select: profileSelect,
    });
    await notifyProfileChange(user);
    return res.status(200).json({ message: "Profile updated", user });
  } catch (error) {
    console.error("Update profile error:", error);
    return res.status(500).json({
      message: "Something went wrong while updating your profile",
    });
  }
};

export const setAvatar = async (req, res) => {
  const file = req.file;

  try {
    if (!file) {
      return res.status(400).json({ message: "Choose a picture to upload" });
    }

    const existing = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { avatarUrl: true },
    });

    const user = await prisma.user.update({
      where: { id: req.user.userId },
      data: { avatarUrl: file.filename },
      select: profileSelect,
    });

    // the old picture is no longer needed
    if (existing?.avatarUrl) await removeStoredFile(existing.avatarUrl);
    await notifyProfileChange(user);
    return res.status(200).json({ message: "Picture updated", user });
  } catch (error) {
    // nothing was saved, so don't leave the new file on disk
    if (file) await removeStoredFile(file.filename);
    console.error("Set avatar error:", error);
    return res.status(500).json({
      message: "Something went wrong while saving your picture",
    });
  }
};

export const removeAvatar = async (req, res) => {
  try {
    const existing = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { avatarUrl: true },
    });

    const user = await prisma.user.update({
      where: { id: req.user.userId },
      data: { avatarUrl: null },
      select: profileSelect,
    });

    if (existing?.avatarUrl) await removeStoredFile(existing.avatarUrl);
    await notifyProfileChange(user);
    return res.status(200).json({ message: "Picture removed", user });
  } catch (error) {
    console.error("Remove avatar error:", error);
    return res.status(500).json({
      message: "Something went wrong while removing your picture",
    });
  }
};

// any logged-in user may view anyone's picture
export const getAvatar = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    const user = await prisma.user.findUnique({
      where: { id },
      select: { avatarUrl: true },
    });

    if (!user?.avatarUrl) {
      return res.status(404).json({ message: "No picture" });
    }

    const type = MIME_BY_EXTENSION[path.extname(user.avatarUrl).toLowerCase()];
    if (!type) {
      return res.status(404).json({ message: "No picture" });
    }

    res.sendFile(
      storedFilePath(user.avatarUrl),
      {
        headers: {
          "Content-Type": type,
          "X-Content-Type-Options": "nosniff",
          // check with the server each time, so a new picture shows up right away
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
    console.error("Get avatar error:", error);
    if (!res.headersSent) {
      res.status(500).json({ message: "Something went wrong" });
    }
  }
};
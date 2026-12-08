import crypto from "crypto";
import multer from "multer";

import prisma from "../config/prisma.js";
import { UPLOAD_DIR, ALLOWED_TYPES, MAX_FILE_SIZE } from "../config/uploads.js";

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  // random name + an extension we choose, never the user's own filename
  filename: (req, file, cb) =>
    cb(null, `${crypto.randomUUID()}${ALLOWED_TYPES[file.mimetype]}`),
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_TYPES[file.mimetype]) {
      return cb(new Error("FILE_TYPE_NOT_ALLOWED"));
    }
    cb(null, true);
  },
});

// Only members of the conversation may upload (checked BEFORE saving the file)
export async function ensureMember(req, res, next) {
  try {
    const conversationId = Number(req.params.id);
    if (!Number.isInteger(conversationId)) {
      return res.status(400).json({ message: "Invalid conversation id" });
    }

    const member = await prisma.conversationMember.findUnique({
      where: {
        conversationId_userId: { conversationId, userId: req.user.userId },
      },
    });

    if (!member) {
      return res
        .status(403)
        .json({ message: "You are not a member of this conversation" });
    }

    next();
  } catch (error) {
    console.error("Membership check error:", error);
    return res.status(500).json({ message: "Something went wrong" });
  }
}

// Accepts one optional file in the "file" field and turns errors into clean JSON
export function uploadAttachment(req, res, next) {
  upload.single("file")(req, res, (err) => {
    if (!err) return next();

    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ message: "File is too large (max 10 MB)" });
    }
    if (err.message === "FILE_TYPE_NOT_ALLOWED") {
      return res.status(400).json({ message: "This file type is not allowed" });
    }
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ message: "Invalid file upload" });
    }

    console.error("Upload error:", err);
    return res.status(500).json({ message: "Something went wrong during upload" });
  });
}
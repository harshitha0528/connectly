import crypto from "crypto";
import multer from "multer";

import { UPLOAD_DIR } from "../config/uploads.js";

export const AVATAR_TYPES = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const MAX_AVATAR_SIZE = 2 * 1024 * 1024; // 2 MB

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    // random name + an extension we choose, never the user's own filename
    filename: (req, file, cb) =>
      cb(null, `${crypto.randomUUID()}${AVATAR_TYPES[file.mimetype]}`),
  }),
  limits: { fileSize: MAX_AVATAR_SIZE, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!AVATAR_TYPES[file.mimetype]) {
      return cb(new Error("AVATAR_TYPE_NOT_ALLOWED"));
    }
    cb(null, true);
  },
});

// Accepts one image in the "avatar" field and turns errors into clean JSON
export function uploadAvatar(req, res, next) {
  upload.single("avatar")(req, res, (err) => {
    if (!err) return next();

    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ message: "Picture is too large (max 2 MB)" });
    }
    if (err.message === "AVATAR_TYPE_NOT_ALLOWED") {
      return res
        .status(400)
        .json({ message: "Picture must be a JPG, PNG or WebP image" });
    }

    console.error("Avatar upload error:", err);
    return res.status(400).json({ message: "Invalid picture upload" });
  });
}
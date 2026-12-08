import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// backend/uploads (two levels above src/config)
export const UPLOAD_DIR = fileURLToPath(new URL("../../uploads", import.meta.url));

export const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

// allowed MIME types -> the extension we store them with
export const ALLOWED_TYPES = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
};

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export function storedFilePath(storedName) {
  // path.basename stops anything like "../" from escaping the uploads folder
  return path.join(UPLOAD_DIR, path.basename(storedName));
}

export async function removeStoredFile(storedName) {
  try {
    await fs.promises.unlink(storedFilePath(storedName));
  } catch {
    // file already gone: nothing to do
  }
}
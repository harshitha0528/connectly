import express from "express";

import {
  createOrGetConversation,
  createGroup,
  getConversations,
  markAsRead,
} from "../controllers/conversations.controller.js";
import {
  addMembers,
  removeMember,
  leaveGroup,
  renameGroup,
  setGroupAvatar,
  removeGroupAvatar,
  getGroupAvatar,
} from "../controllers/group.controller.js";
import {
  getMessages,
  sendMessage,
  editMessage,
  deleteMessage,
  setReaction,
  removeReaction,
} from "../controllers/messages.controller.js";
import { downloadAttachment } from "../controllers/attachments.controller.js";
import { authenticateUser } from "../middleware/auth.middleware.js";
import {
  ensureMember,
  uploadAttachment,
} from "../middleware/upload.middleware.js";

import { uploadAvatar } from "../middleware/avatar.middleware.js";

const router = express.Router();

router.get("/", authenticateUser, getConversations);
router.post("/", authenticateUser, createOrGetConversation);
router.post("/group", authenticateUser, createGroup);
router.post("/:id/read", authenticateUser, markAsRead);

router.post("/:id/members", authenticateUser, addMembers);
router.delete("/:id/members/:userId", authenticateUser, removeMember);
router.post("/:id/leave", authenticateUser, leaveGroup);

router.patch("/:id", authenticateUser, renameGroup);
router.post("/:id/avatar", authenticateUser, uploadAvatar, setGroupAvatar);
router.delete("/:id/avatar", authenticateUser, removeGroupAvatar);
router.get("/:id/avatar", authenticateUser, getGroupAvatar);

router.get("/:id/messages", authenticateUser, getMessages);
router.post(
  "/:id/messages",
  authenticateUser,
  ensureMember,
  uploadAttachment,
  sendMessage,
);
router.get("/:id/attachments/:attachmentId", authenticateUser, downloadAttachment);
router.patch("/:id/messages/:messageId", authenticateUser, editMessage);
router.delete("/:id/messages/:messageId", authenticateUser, deleteMessage);
router.put("/:id/messages/:messageId/reaction", authenticateUser, setReaction);
router.delete("/:id/messages/:messageId/reaction", authenticateUser, removeReaction);

export default router;
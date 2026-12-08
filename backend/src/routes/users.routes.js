import express from "express";

import {
  getUsers,
  updateProfile,
  setAvatar,
  removeAvatar,
  getAvatar,
} from "../controllers/users.controller.js";
import { authenticateUser } from "../middleware/auth.middleware.js";
import { uploadAvatar } from "../middleware/avatar.middleware.js";

const router = express.Router();

router.get("/", authenticateUser, getUsers);

router.patch("/me", authenticateUser, updateProfile);
router.post("/me/avatar", authenticateUser, uploadAvatar, setAvatar);
router.delete("/me/avatar", authenticateUser, removeAvatar);

router.get("/:id/avatar", authenticateUser, getAvatar);

export default router;
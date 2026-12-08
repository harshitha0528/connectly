import prisma from "../config/prisma.js";
import { storedFilePath } from "../config/uploads.js";

export const downloadAttachment = async (req, res) => {
  try {
    const userId = req.user.userId;
    const conversationId = Number(req.params.id);
    const attachmentId = Number(req.params.attachmentId);

    if (!Number.isInteger(conversationId) || !Number.isInteger(attachmentId)) {
      return res.status(400).json({ message: "Invalid conversation or file id" });
    }

    const member = await prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
    });

    if (!member) {
      return res
        .status(403)
        .json({ message: "You are not a member of this conversation" });
    }

    const attachment = await prisma.attachment.findUnique({
      where: { id: attachmentId },
      include: { message: { select: { conversationId: true } } },
    });

    // the file must belong to a message in THIS conversation
    if (!attachment || attachment.message.conversationId !== conversationId) {
      return res.status(404).json({ message: "File not found" });
    }

    // images may display in the page; everything else is downloaded
    const inline = attachment.mimeType.startsWith("image/");
    const disposition = inline ? "inline" : "attachment";

    res.sendFile(
      storedFilePath(attachment.storedName),
      {
        headers: {
          "Content-Type": attachment.mimeType,
          "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(attachment.originalName)}`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=3600",
        },
      },
      (err) => {
        if (err && !res.headersSent) {
          res.status(404).json({ message: "File not found" });
        }
      },
    );
  } catch (error) {
    console.error("Download attachment error:", error);
    if (!res.headersSent) {
      res.status(500).json({
        message: "Something went wrong while fetching the file",
      });
    }
  }
};
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import {
  deleteAllIncomingScans,
  deleteIncomingScan,
  getIncomingScanFile,
  listIncomingScans,
  uploadIncomingScan,
} from "../controllers/scans-inbox.controller.js";
import { requireAdmin } from "../middleware/authenticate.js";
import { ensureScansIncomingDir, SCANS_INCOMING_DIR } from "../services/scans-inbox.service.js";

/** Writes straight into the shared folder — same naming scheme as the xerox-receiver service. */
const readScanFile = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, done) => {
      ensureScansIncomingDir();
      done(null, SCANS_INCOMING_DIR);
    },
    filename: (_req, file, done) => {
      const safe = path
        .basename(file.originalname || "scan")
        .replace(/[^a-zA-Z0-9._-]/g, "_");
      done(null, `${Date.now()}_${randomUUID().slice(0, 8)}_${safe || "scan"}`);
    },
  }),
  limits: { fileSize: 150 * 1024 * 1024, files: 1 },
}).single("file");

/** Admin-only: /admin/scans-inbox — browse, upload, delete scanned sheets picked up from the Xerox shop. */
export const adminScansInboxRouter = Router();
adminScansInboxRouter.use(requireAdmin);
adminScansInboxRouter.get("/", listIncomingScans);
adminScansInboxRouter.post("/", readScanFile, uploadIncomingScan);
adminScansInboxRouter.delete("/", deleteAllIncomingScans);
adminScansInboxRouter.get("/:name/file", getIncomingScanFile);
adminScansInboxRouter.delete("/:name", deleteIncomingScan);

import type { RequestHandler } from "express";
import * as scansInboxService from "../services/scans-inbox.service.js";
import { sendSuccess } from "../utils/api-response.js";
import { AppError } from "../utils/app-error.js";

export const listIncomingScans: RequestHandler = async (_req, res) => {
  sendSuccess(res, await scansInboxService.listIncomingScans());
};

/** Admin UI upload — multer has already written the file into the shared incoming folder. */
export const uploadIncomingScan: RequestHandler = async (req, res) => {
  const file = req.file;
  if (!file?.path) throw new AppError(400, "Choose a file to upload");
  sendSuccess(res, await scansInboxService.describeScanFile(file.path), 201);
};

export const getIncomingScanFile: RequestHandler<{ name: string }> = async (req, res) => {
  const name = String(req.params.name ?? "");
  const full = await scansInboxService.getIncomingScanPath(name);
  const download = req.query.download === "1" || req.query.download === "true";
  res.sendFile(full, {
    headers: {
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${encodeURIComponent(name)}"`,
      "Cache-Control": "private, no-store",
    },
  });
};

export const deleteIncomingScan: RequestHandler<{ name: string }> = async (req, res) => {
  sendSuccess(res, await scansInboxService.deleteIncomingScan(String(req.params.name ?? "")));
};

export const deleteAllIncomingScans: RequestHandler = async (_req, res) => {
  sendSuccess(res, await scansInboxService.deleteAllIncomingScans());
};

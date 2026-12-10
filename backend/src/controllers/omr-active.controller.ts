import type { RequestHandler } from "express";
import type { OmrActiveResetInput } from "../schemas/omr-active.schema.js";
import * as scanService from "../scan/service.js";
import { sendSuccess } from "../utils/api-response.js";

export const listActiveOmrScans: RequestHandler = async (_req, res) => {
  sendSuccess(res, await scanService.listActiveOmrScans());
};

export const resetActiveOmrScan: RequestHandler<unknown, unknown, OmrActiveResetInput> = async (
  req,
  res,
) => {
  sendSuccess(res, await scanService.adminResetActiveOmrScan(req.body));
};

import type { RequestHandler } from "express";
import type { DataEntryProgressQueryInput } from "../schemas/data-entry.schema.js";
import * as dataEntryService from "../services/data-entry.service.js";
import { sendSuccess } from "../utils/api-response.js";

export const getDataEntryProgress: RequestHandler = async (req, res) => {
  sendSuccess(
    res,
    await dataEntryService.getDataEntryProgress(
      req.query as unknown as DataEntryProgressQueryInput,
    ),
  );
};

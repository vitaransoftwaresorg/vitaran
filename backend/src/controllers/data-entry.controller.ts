import type { RequestHandler } from "express";
import type { DataEntryProgressQueryInput } from "../schemas/data-entry.schema.js";
import * as dataEntryService from "../services/data-entry.service.js";
import { sendSuccess } from "../utils/api-response.js";
import { sendPdf } from "../utils/pdf.js";

export const getDataEntryProgress: RequestHandler = async (req, res) => {
  sendSuccess(
    res,
    await dataEntryService.getDataEntryProgress(
      req.query as unknown as DataEntryProgressQueryInput,
    ),
  );
};

export const getPendingSchoolsPdf: RequestHandler = async (_req, res) => {
  sendPdf(res, await dataEntryService.getPendingSchoolsPdf());
};

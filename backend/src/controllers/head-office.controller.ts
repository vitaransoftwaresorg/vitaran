import type { RequestHandler } from "express";
import { z } from "zod";
import type {
  CreateHeadOfficeInput,
  HeadOfficeCodeAvailabilityQuery,
  HeadOfficeEmailAvailabilityQuery,
  UpdateHeadOfficeInput,
} from "../schemas/head-office.schema.js";
import * as headOfficeService from "../services/head-office.service.js";
import { sendSuccess } from "../utils/api-response.js";

type IdParams = { id: string };

export const resetHeadOfficePasswordBodySchema = z.object({
  password: z.string().min(4, "Use at least 4 characters").max(128),
});
type ResetHeadOfficePasswordInput = z.infer<typeof resetHeadOfficePasswordBodySchema>;

export const listHeadOffices: RequestHandler = async (_req, res) => {
  sendSuccess(res, await headOfficeService.listHeadOffices());
};

export const getCodeAvailability: RequestHandler = async (req, res) => {
  const { code, excludeId } = req.query as unknown as HeadOfficeCodeAvailabilityQuery;
  sendSuccess(res, await headOfficeService.getCodeAvailability(code, excludeId));
};

export const getEmailAvailability: RequestHandler = async (req, res) => {
  const { email, excludeId } = req.query as unknown as HeadOfficeEmailAvailabilityQuery;
  sendSuccess(res, await headOfficeService.getEmailAvailability(email, excludeId));
};

export const getNextOfficeCode: RequestHandler = async (_req, res) => {
  sendSuccess(res, await headOfficeService.getNextOfficeCode());
};

export const getHeadOffice: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await headOfficeService.getHeadOffice(req.params.id));
};

export const createHeadOffice: RequestHandler = async (req, res) => {
  sendSuccess(res, await headOfficeService.createHeadOffice(req.body as CreateHeadOfficeInput), 201);
};

export const updateHeadOffice: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(
    res,
    await headOfficeService.updateHeadOffice(req.params.id, req.body as UpdateHeadOfficeInput),
  );
};

export const deleteHeadOffice: RequestHandler<IdParams> = async (req, res) => {
  await headOfficeService.deleteHeadOffice(req.params.id);
  res.status(204).end();
};

export const sendHeadOfficeCredentials: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await headOfficeService.sendHeadOfficeCredentials(req.params.id));
};

export const resetHeadOfficePassword: RequestHandler<
  IdParams,
  unknown,
  ResetHeadOfficePasswordInput
> = async (req, res) => {
  sendSuccess(res, await headOfficeService.resetHeadOfficePassword(req.params.id, req.body.password));
};

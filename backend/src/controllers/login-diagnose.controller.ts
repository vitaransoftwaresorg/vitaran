import type { RequestHandler } from "express";
import type {
  LoginDiagnoseQueryInput,
  LoginDiagnoseResetInput,
} from "../schemas/login-diagnose.schema.js";
import * as loginDiagnoseService from "../services/login-diagnose.service.js";
import { sendSuccess } from "../utils/api-response.js";

export const diagnoseLogin: RequestHandler = async (req, res) => {
  sendSuccess(
    res,
    await loginDiagnoseService.diagnoseLogin(req.query as unknown as LoginDiagnoseQueryInput),
  );
};

export const resetLoginSessions: RequestHandler<
  unknown,
  unknown,
  LoginDiagnoseResetInput
> = async (req, res) => {
  sendSuccess(res, await loginDiagnoseService.resetLoginSessions(req.body));
};

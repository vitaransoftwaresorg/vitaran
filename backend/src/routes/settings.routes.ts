import { Router } from "express";
import {
  diagnoseLogin,
  resetLoginSessions,
} from "../controllers/login-diagnose.controller.js";
import { getDataEntryProgress, getPendingSchoolsPdf } from "../controllers/data-entry.controller.js";
import { listActiveOmrScans, resetActiveOmrScan } from "../controllers/omr-active.controller.js";
import { getAdminSettings, getPublicSettings, updateAdminSettings } from "../controllers/settings.controller.js";
import { requireRootAdmin } from "../middleware/authenticate.js";
import { validate } from "../middleware/validate.js";
import { dataEntryProgressQuerySchema } from "../schemas/data-entry.schema.js";
import {
  loginDiagnoseQuerySchema,
  loginDiagnoseResetSchema,
} from "../schemas/login-diagnose.schema.js";
import { omrActiveResetSchema } from "../schemas/omr-active.schema.js";
import { updateAppSettingsSchema } from "../schemas/settings.schema.js";

/** Public maintenance flag for school/teacher portals. */
export const publicSettingsRouter = Router();
publicSettingsRouter.get("/", getPublicSettings);

/** Admin platform settings — root admin only. */
export const adminSettingsRouter = Router();
adminSettingsRouter.use(requireRootAdmin);
adminSettingsRouter.get("/", getAdminSettings);
adminSettingsRouter.patch("/", validate(updateAppSettingsSchema), updateAdminSettings);
adminSettingsRouter.get(
  "/login-diagnose",
  validate(loginDiagnoseQuerySchema, "query"),
  diagnoseLogin,
);
adminSettingsRouter.get(
  "/data-entry",
  validate(dataEntryProgressQuerySchema, "query"),
  getDataEntryProgress,
);
adminSettingsRouter.get("/data-entry/pending-pdf", getPendingSchoolsPdf);
adminSettingsRouter.post(
  "/login-diagnose/reset",
  validate(loginDiagnoseResetSchema),
  resetLoginSessions,
);
adminSettingsRouter.get("/omr-active", listActiveOmrScans);
adminSettingsRouter.post(
  "/omr-active/reset",
  validate(omrActiveResetSchema),
  resetActiveOmrScan,
);

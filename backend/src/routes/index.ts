import { Router } from "express";
import { getAdminDashboard } from "../controllers/dashboard.controller.js";
import { requireAdmin } from "../middleware/authenticate.js";
import {
  answerKeyRouter,
  publicAnswerKeyRouter,
  schoolAnswerKeyRouter,
  teacherAnswerKeyRouter,
} from "./answer-key.routes.js";
import { authRouter } from "./auth.routes.js";
import { healthRouter } from "./health.routes.js";
import {
  adminEventsRouter,
  publicEventsRouter,
  schoolEventsRouter,
  teacherEventsRouter,
} from "./live.routes.js";
import {
  publicResultRouter,
  resultRouter,
  schoolResultRouter,
  teacherResultRouter,
} from "./result.routes.js";
import { programCatalogRouter, programRouter } from "./program.routes.js";
import { headOfficeRouter } from "./head-office.routes.js";
import { headOfficePortalRouter } from "./head-office-portal.routes.js";
import { schoolRouter } from "./school.routes.js";
import {
  adminSchoolStudentResourceRouter,
  schoolStudentResourceRouter,
  teacherStudentResourceRouter,
} from "./school-student-resource.routes.js";
import { adminHeadOfficeTeacherResourceRouter } from "./head-office-teacher-resource.routes.js";
import {
  adminRegularTeacherResourceRouter,
  publicRegularTeacherResourceRouter,
} from "./regular-teacher-resource.routes.js";
import {
  adminSchoolSectionRouter,
  schoolSectionRouter,
  teacherSectionRouter,
} from "./section.routes.js";
import {
  adminSchoolStudentRouter,
  adminStudentRouter,
  schoolStudentRouter,
  teacherStudentRouter,
} from "./student.routes.js";
import { adminOmScanRouter, schoolOmScanRouter, teacherOmScanRouter } from "../scan/routes.js";
import { adminScansInboxRouter } from "./scans-inbox.routes.js";
import { schoolTeacherRouter, teacherRouter } from "./teacher.routes.js";
import { adminOperatorRouter } from "./admin-operator.routes.js";
import { adminSettingsRouter, publicSettingsRouter } from "./settings.routes.js";
import { blockIfMaintenance } from "../middleware/maintenance.js";

export const apiRouter = Router();

apiRouter.use("/health", healthRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/settings", publicSettingsRouter);
apiRouter.use("/public/events", publicEventsRouter);
apiRouter.use("/admin/settings", adminSettingsRouter);
apiRouter.use("/admin/operators", adminOperatorRouter);
apiRouter.use("/admin/teacher-resources", adminRegularTeacherResourceRouter);
apiRouter.use("/public/teacher-resources", publicRegularTeacherResourceRouter);
apiRouter.get("/dashboard", requireAdmin, getAdminDashboard);
apiRouter.use("/schools", schoolRouter);
apiRouter.use("/schools/:id/student-resources", adminSchoolStudentResourceRouter);
apiRouter.use("/schools/:schoolId/sections", adminSchoolSectionRouter);
apiRouter.use("/schools/:schoolId/students", adminSchoolStudentRouter);
apiRouter.use("/students", adminStudentRouter);
apiRouter.use("/programs", programRouter);
apiRouter.use("/catalog/programs", programCatalogRouter);
apiRouter.use("/head-offices", headOfficeRouter);
apiRouter.use("/head-offices/:id/teacher-resources", adminHeadOfficeTeacherResourceRouter);
apiRouter.use("/head-office", blockIfMaintenance, headOfficePortalRouter);
apiRouter.use("/teachers", teacherRouter);
apiRouter.use("/answer-keys", answerKeyRouter);
apiRouter.use("/public/answer-keys", publicAnswerKeyRouter);
apiRouter.use("/results", resultRouter);
apiRouter.use("/public/results", publicResultRouter);
apiRouter.use("/school/student-resources", blockIfMaintenance, schoolStudentResourceRouter);
apiRouter.use("/teacher/student-resources", blockIfMaintenance, teacherStudentResourceRouter);
apiRouter.use("/school/teachers", blockIfMaintenance, schoolTeacherRouter);
apiRouter.use("/school/sections", blockIfMaintenance, schoolSectionRouter);
apiRouter.use("/teacher/sections", blockIfMaintenance, teacherSectionRouter);
apiRouter.use("/school/students", blockIfMaintenance, schoolStudentRouter);
apiRouter.use("/school/answer-keys", blockIfMaintenance, schoolAnswerKeyRouter);
apiRouter.use("/school/results", blockIfMaintenance, schoolResultRouter);
apiRouter.use("/admin/events", adminEventsRouter);
apiRouter.use("/school/events", schoolEventsRouter);
apiRouter.use("/teacher/events", teacherEventsRouter);
apiRouter.use("/teacher/answer-keys", blockIfMaintenance, teacherAnswerKeyRouter);
apiRouter.use("/teacher/results", blockIfMaintenance, teacherResultRouter);
apiRouter.use("/teacher/students", blockIfMaintenance, teacherStudentRouter);
apiRouter.use("/omr-scans", adminOmScanRouter);
apiRouter.use("/school/omr-scans", blockIfMaintenance, schoolOmScanRouter);
apiRouter.use("/teacher/omr-scans", blockIfMaintenance, teacherOmScanRouter);
apiRouter.use("/admin/scans-inbox", adminScansInboxRouter);

import { Router } from "express";
import {
  deleteResultSet,
  deleteResultSheet,
  deleteStudentResult,
  getResultSet,
  getResultSetRegradeStatus,
  getResultSheet,
  getResultSheetFile,
  getClassResultTemplate,
  getClassResultPdfFile,
  getClassSectionResultPdfs,
  getSchoolClassSectionResultPdfs,
  getTeacherClassSectionResultPdfs,
  getClassResultExcelFile,
  getSchoolClassResultExcel,
  getTeacherClassResultExcel,
  getClassSectionResultExcelFiles,
  getSchoolClassSectionResultExcels,
  getTeacherClassSectionResultExcels,
  getClassMarksMessageExcelFile,
  getSchoolClassResultPdf,
  getTeacherClassResultPdf,
  getRankCards,
  getResultStats,
  getSchoolResultSet,
  getSchoolResultSetRegradeStatus,
  getSchoolResultSheet,
  getSchoolRankCards,
  getSchoolResultSheetFile,
  getTeacherResultSet,
  getTeacherResultSetRegradeStatus,
  getTeacherResultSheet,
  getTeacherRankCards,
  getTeacherResultSheetFile,
  listResultSets,
  listSchoolResultSets,
  listTeacherResultSets,
  assignWalkInResult,
  saveManualResultSheet,
  setResultSetPublished,
  setResultSheetPublished,
  listPublicResultSets,
  getPublicResultSet,
  getPublicResultSetRegradeStatus,
  getPublicResultSheet,
  getPublicResultSheetFile,
} from "../controllers/result.controller.js";
import { requireAdmin, requireSchool, requireTeacher } from "../middleware/authenticate.js";
import { validate } from "../middleware/validate.js";
import {
  assignWalkInResultSchema,
  classResultTemplateQuerySchema,
  deleteStudentResultSchema,
  listPublicResultSetsQuerySchema,
  listResultSetsQuerySchema,
  manualResultSheetSchema,
  resultSetIdParamsSchema,
  resultSheetParamsSchema,
} from "../schemas/result.schema.js";
import { publishBodySchema } from "../schemas/publish.schema.js";

const validateId = validate(resultSetIdParamsSchema, "params");
const validateSheet = validate(resultSheetParamsSchema, "params");

export const resultRouter = Router();

resultRouter.use(requireAdmin);

resultRouter.get("/", validate(listResultSetsQuerySchema, "query"), listResultSets);
resultRouter.post("/manual", validate(manualResultSheetSchema), saveManualResultSheet);
resultRouter.get("/class-template", validate(classResultTemplateQuerySchema, "query"), getClassResultTemplate);
resultRouter.get("/stats", getResultStats);
resultRouter.get("/:id", validateId, getResultSet);
resultRouter.get("/:id/regrade-status", validateId, getResultSetRegradeStatus);
resultRouter.delete("/:id", validateId, deleteResultSet);
resultRouter.patch("/:id/publish", validateId, validate(publishBodySchema, "body"), setResultSetPublished);
resultRouter.patch(
  "/:id/classes/:classLevel/publish",
  validateSheet,
  validate(publishBodySchema, "body"),
  setResultSheetPublished,
);
resultRouter.post(
  "/:id/classes/:classLevel/assign-roll",
  validateSheet,
  validate(assignWalkInResultSchema),
  assignWalkInResult,
);
resultRouter.post(
  "/:id/classes/:classLevel/delete-student",
  validateSheet,
  validate(deleteStudentResultSchema),
  deleteStudentResult,
);
resultRouter.delete("/:id/classes/:classLevel", validateSheet, deleteResultSheet);
resultRouter.get("/:id/classes/:classLevel", validateSheet, getResultSheet);
resultRouter.get("/:id/classes/:classLevel/file", validateSheet, getResultSheetFile);
resultRouter.get("/:id/classes/:classLevel/rank-cards", validateSheet, getRankCards);
resultRouter.get("/:id/classes/:classLevel/result-pdf", validateSheet, getClassResultPdfFile);
resultRouter.get("/:id/classes/:classLevel/result-pdf-sections", validateSheet, getClassSectionResultPdfs);
resultRouter.get("/:id/classes/:classLevel/result-excel", validateSheet, getClassResultExcelFile);
resultRouter.get(
  "/:id/classes/:classLevel/result-excel-sections",
  validateSheet,
  getClassSectionResultExcelFiles,
);
resultRouter.get("/:id/classes/:classLevel/marks-message", validateSheet, getClassMarksMessageExcelFile);

/** Results as seen by a signed-in school: only its own. */
export const schoolResultRouter = Router();

schoolResultRouter.use(requireSchool);

schoolResultRouter.get("/", listSchoolResultSets);
schoolResultRouter.get("/:id", validateId, getSchoolResultSet);
schoolResultRouter.get("/:id/regrade-status", validateId, getSchoolResultSetRegradeStatus);
schoolResultRouter.get("/:id/classes/:classLevel", validateSheet, getSchoolResultSheet);
schoolResultRouter.get("/:id/classes/:classLevel/file", validateSheet, getSchoolResultSheetFile);
schoolResultRouter.get("/:id/classes/:classLevel/rank-cards", validateSheet, getSchoolRankCards);
schoolResultRouter.get("/:id/classes/:classLevel/result-pdf", validateSheet, getSchoolClassResultPdf);
schoolResultRouter.get(
  "/:id/classes/:classLevel/result-pdf-sections",
  validateSheet,
  getSchoolClassSectionResultPdfs,
);
schoolResultRouter.get("/:id/classes/:classLevel/result-excel", validateSheet, getSchoolClassResultExcel);
schoolResultRouter.get(
  "/:id/classes/:classLevel/result-excel-sections",
  validateSheet,
  getSchoolClassSectionResultExcels,
);

/** Results as seen by a signed-in teacher (class-scoped). */
export const teacherResultRouter = Router();

teacherResultRouter.use(requireTeacher);

teacherResultRouter.get("/", listTeacherResultSets);
teacherResultRouter.get("/:id", validateId, getTeacherResultSet);
teacherResultRouter.get("/:id/regrade-status", validateId, getTeacherResultSetRegradeStatus);
teacherResultRouter.get("/:id/classes/:classLevel", validateSheet, getTeacherResultSheet);
teacherResultRouter.get("/:id/classes/:classLevel/file", validateSheet, getTeacherResultSheetFile);
teacherResultRouter.get("/:id/classes/:classLevel/rank-cards", validateSheet, getTeacherRankCards);
teacherResultRouter.get("/:id/classes/:classLevel/result-pdf", validateSheet, getTeacherClassResultPdf);
teacherResultRouter.get(
  "/:id/classes/:classLevel/result-pdf-sections",
  validateSheet,
  getTeacherClassSectionResultPdfs,
);
teacherResultRouter.get("/:id/classes/:classLevel/result-excel", validateSheet, getTeacherClassResultExcel);
teacherResultRouter.get(
  "/:id/classes/:classLevel/result-excel-sections",
  validateSheet,
  getTeacherClassSectionResultExcels,
);

/** Public published results (gated by admin resultsPublic setting). */
export const publicResultRouter = Router();

publicResultRouter.get("/", validate(listPublicResultSetsQuerySchema, "query"), listPublicResultSets);
publicResultRouter.get("/:id", validateId, getPublicResultSet);
publicResultRouter.get("/:id/regrade-status", validateId, getPublicResultSetRegradeStatus);
publicResultRouter.get("/:id/classes/:classLevel", validateSheet, getPublicResultSheet);
publicResultRouter.get("/:id/classes/:classLevel/file", validateSheet, getPublicResultSheetFile);


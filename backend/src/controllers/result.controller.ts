import type { RequestHandler, Response } from "express";
import type {
  AssignWalkInResultInput,
  ClassResultTemplateQuery,
  DeleteStudentResultInput,
  ListResultSetsQuery,
  ManualResultSheetInput,
  ResultSheetParams,
} from "../schemas/result.schema.js";
import type { PublishBody } from "../schemas/publish.schema.js";
import * as resultService from "../services/result.service.js";
import {
  getClassResultPdf,
  getClassResultPdfBySection,
  getRankCards as getRankCardFiles,
} from "../services/rank-card.service.js";
import {
  getClassMarksMessageExcel,
  getClassResultExcel,
  getClassSectionResultExcels,
} from "../services/result-export.service.js";
import type { ContentActor } from "../services/content-access.js";
import type { SchoolAccountDto } from "../services/school.service.js";
import type { TeacherAccountDto } from "../services/teacher.service.js";
import { sendSuccess } from "../utils/api-response.js";
import { EXCEL_MIME_TYPE } from "../utils/excel.js";

type IdParams = { id: string };

const signedInSchool = (res: Response) => res.locals.school as SchoolAccountDto;
const signedInTeacher = (res: Response): ContentActor => ({
  kind: "teacher",
  teacher: res.locals.teacher as TeacherAccountDto,
});
const sheetParams = (params: unknown) => params as ResultSheetParams;

function sendExcel(res: Response, { fileName, data }: { fileName: string; data: Uint8Array }) {
  res
    .type(EXCEL_MIME_TYPE)
    .set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    .send(Buffer.from(data));
}

export const listResultSets: RequestHandler = async (req, res) => {
  sendSuccess(res, await resultService.listResultSets(req.query as unknown as ListResultSetsQuery));
};

export const getResultStats: RequestHandler = async (_req, res) => {
  sendSuccess(res, await resultService.getResultStats());
};

export const getResultSet: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await resultService.getResultSet(req.params.id));
};

export const getResultSetRegradeStatus: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await resultService.getResultSetRegradeStatus(req.params.id));
};

export const getSchoolResultSetRegradeStatus: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await resultService.getResultSetRegradeStatus(req.params.id, signedInSchool(res)));
};

export const getTeacherResultSetRegradeStatus: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await resultService.getResultSetRegradeStatus(req.params.id, signedInTeacher(res)));
};

export const getPublicResultSetRegradeStatus: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await resultService.getPublicResultSetRegradeStatus(req.params.id));
};

export const getClassResultTemplate: RequestHandler = async (req, res) => {
  sendSuccess(
    res,
    await resultService.getClassResultTemplate(req.query as unknown as ClassResultTemplateQuery),
  );
};

export const saveManualResultSheet: RequestHandler = async (req, res) => {
  sendSuccess(res, await resultService.saveManualResultSheet(req.body as ManualResultSheetInput), 201);
};

export const setResultSetPublished: RequestHandler<IdParams> = async (req, res) => {
  const { published } = req.body as PublishBody;
  sendSuccess(res, await resultService.setResultSetPublished(req.params.id, published));
};

export const setResultSheetPublished: RequestHandler = async (req, res) => {
  const { id, classLevel } = sheetParams(req.params);
  const { published } = req.body as PublishBody;
  sendSuccess(res, await resultService.setResultSheetPublished(id, classLevel, published));
};

export const assignWalkInResult: RequestHandler = async (req, res) => {
  sendSuccess(
    res,
    await resultService.assignWalkInResult(
      sheetParams(req.params),
      req.body as AssignWalkInResultInput,
    ),
  );
};

export const deleteStudentResult: RequestHandler = async (req, res) => {
  sendSuccess(
    res,
    await resultService.deleteStudentResult(
      sheetParams(req.params),
      req.body as DeleteStudentResultInput,
    ),
  );
};

export const listPublicResultSets: RequestHandler = async (req, res) => {
  const school = typeof req.query.school === "string" ? req.query.school : undefined;
  sendSuccess(res, await resultService.listPublicResultSets(school));
};

export const getPublicResultSet: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await resultService.getPublicResultSet(req.params.id));
};

export const getPublicResultSheet: RequestHandler = async (req, res) => {
  sendSuccess(res, await resultService.getPublicResultSheet(sheetParams(req.params)));
};

export const getPublicResultSheetFile: RequestHandler = async (req, res) => {
  sendExcel(res, await resultService.getPublicResultSheetFile(sheetParams(req.params)));
};

export const deleteResultSet: RequestHandler<IdParams> = async (req, res) => {
  await resultService.deleteResultSet(req.params.id);
  res.status(204).end();
};

export const deleteResultSheet: RequestHandler = async (req, res) => {
  const { id, classLevel } = sheetParams(req.params);
  await resultService.deleteResultSheet(id, classLevel);
  res.status(204).end();
};

export const getResultSheet: RequestHandler = async (req, res) => {
  sendSuccess(res, await resultService.getResultSheet(sheetParams(req.params)));
};

function rankCardsHandler(viewerOf: (res: Response) => ContentActor | SchoolAccountDto | undefined): RequestHandler {
  return async (req, res) => {
    const roll = typeof req.query.roll === "string" ? req.query.roll.trim().slice(0, 64) : "";
    const format = req.query.format === "jpg" ? "jpg" : "pdf";
    const file = await getRankCardFiles(sheetParams(req.params), { roll: roll || undefined, format }, viewerOf(res));
    res
      .type(file.type)
      .set("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      .set("Cache-Control", "private, no-store")
      .send(file.data);
  };
}

function classResultPdfHandler(viewerOf: (res: Response) => ContentActor | SchoolAccountDto | undefined): RequestHandler {
  return async (req, res) => {
    const bySection =
      req.query.bySection === "1" ||
      req.query.bySection === "true" ||
      String(req.query.bySection || "").toLowerCase() === "yes";
    const file = bySection
      ? await getClassResultPdfBySection(sheetParams(req.params), viewerOf(res))
      : await getClassResultPdf(sheetParams(req.params), viewerOf(res));
    // Zip must download (attachment); single PDF can open inline for print preview.
    const disposition = bySection || file.type === "application/zip" ? "attachment" : "inline";
    res
      .type(file.type)
      .set("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      .set("Cache-Control", "private, no-store")
      .send(file.data);
  };
}

/** Always a zip: one PDF per section (School-Class-6-A-Test-5-results.pdf, …). */
function classSectionResultPdfHandler(
  viewerOf: (res: Response) => ContentActor | SchoolAccountDto | undefined,
): RequestHandler {
  return async (req, res) => {
    const file = await getClassResultPdfBySection(sheetParams(req.params), viewerOf(res));
    res
      .type(file.type)
      .set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      .set("Cache-Control", "private, no-store")
      .send(file.data);
  };
}

export const getClassResultPdfFile = classResultPdfHandler(() => undefined);
export const getSchoolClassResultPdf = classResultPdfHandler(signedInSchool);
export const getTeacherClassResultPdf = classResultPdfHandler(signedInTeacher);

export const getClassSectionResultPdfs = classSectionResultPdfHandler(() => undefined);
export const getSchoolClassSectionResultPdfs = classSectionResultPdfHandler(signedInSchool);
export const getTeacherClassSectionResultPdfs = classSectionResultPdfHandler(signedInTeacher);

function classResultExcelHandler(
  viewerOf: (res: Response) => ContentActor | SchoolAccountDto | undefined,
): RequestHandler {
  return async (req, res) => {
    sendExcel(res, await getClassResultExcel(sheetParams(req.params), viewerOf(res)));
  };
}

/** Zip: one .xlsx per section. */
function classSectionResultExcelHandler(
  viewerOf: (res: Response) => ContentActor | SchoolAccountDto | undefined,
): RequestHandler {
  return async (req, res) => {
    const file = await getClassSectionResultExcels(sheetParams(req.params), viewerOf(res));
    res
      .type(file.type)
      .set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      .set("Cache-Control", "private, no-store")
      .send(file.data);
  };
}

export const getClassResultExcelFile = classResultExcelHandler(() => undefined);
export const getSchoolClassResultExcel = classResultExcelHandler(signedInSchool);
export const getTeacherClassResultExcel = classResultExcelHandler(signedInTeacher);

export const getClassSectionResultExcelFiles = classSectionResultExcelHandler(() => undefined);
export const getSchoolClassSectionResultExcels = classSectionResultExcelHandler(signedInSchool);
export const getTeacherClassSectionResultExcels = classSectionResultExcelHandler(signedInTeacher);

/** Admin only: marks + parent message sheet for the class. */
export const getClassMarksMessageExcelFile: RequestHandler = async (req, res) => {
  sendExcel(res, await getClassMarksMessageExcel(sheetParams(req.params)));
};

export const getRankCards = rankCardsHandler(() => undefined);
export const getSchoolRankCards = rankCardsHandler(signedInSchool);
export const getTeacherRankCards = rankCardsHandler(signedInTeacher);

export const getResultSheetFile: RequestHandler = async (req, res) => {
  sendExcel(res, await resultService.getResultSheetFile(sheetParams(req.params)));
};

export const listSchoolResultSets: RequestHandler = async (_req, res) => {
  sendSuccess(res, await resultService.listSchoolResultSets(signedInSchool(res)));
};

export const getSchoolResultSet: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await resultService.getResultSet(req.params.id, signedInSchool(res)));
};

export const getSchoolResultSheet: RequestHandler = async (req, res) => {
  sendSuccess(res, await resultService.getResultSheet(sheetParams(req.params), signedInSchool(res)));
};

export const getSchoolResultSheetFile: RequestHandler = async (req, res) => {
  sendExcel(res, await resultService.getResultSheetFile(sheetParams(req.params), signedInSchool(res)));
};

export const listTeacherResultSets: RequestHandler = async (_req, res) => {
  sendSuccess(res, await resultService.listVisibleResultSets(signedInTeacher(res)));
};

export const getTeacherResultSet: RequestHandler<IdParams> = async (req, res) => {
  sendSuccess(res, await resultService.getResultSet(req.params.id, signedInTeacher(res)));
};

export const getTeacherResultSheet: RequestHandler = async (req, res) => {
  sendSuccess(res, await resultService.getResultSheet(sheetParams(req.params), signedInTeacher(res)));
};

export const getTeacherResultSheetFile: RequestHandler = async (req, res) => {
  sendExcel(res, await resultService.getResultSheetFile(sheetParams(req.params), signedInTeacher(res)));
};


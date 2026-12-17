import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Router, type RequestHandler, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { requireAdmin, requireSchool, requireTeacher } from "../middleware/authenticate.js";
import { omrScanRateLimit } from "../middleware/rate-limit.js";
import { validate } from "../middleware/validate.js";
import type { SchoolAccountDto } from "../services/school.service.js";
import * as settingsService from "../services/settings.service.js";
import type { TeacherAccountDto } from "../services/teacher.service.js";
import { sendSuccess } from "../utils/api-response.js";
import { AppError } from "../utils/app-error.js";
import { MAX_PDF_PAGES } from "./pdf-pages.js";
import { omrUploadDir } from "./pending-store.js";
import * as scanService from "./service.js";

const requireSchoolOmrEnabled: RequestHandler = async (_req, _res, next) => {
  const settings = await settingsService.getPublicSettings();
  if (!settings.schoolDesktopOmrEnabled && !settings.schoolMobileOmrEnabled) {
    next(new AppError(403, "OMR scan is disabled for schools. Ask the admin to turn it on."));
    return;
  }
  next();
};

const requireTeacherOmrEnabled: RequestHandler = async (_req, _res, next) => {
  const settings = await settingsService.getPublicSettings();
  if (!settings.teacherDesktopOmrEnabled && !settings.teacherMobileOmrEnabled) {
    next(new AppError(403, "OMR scan is disabled for teachers. Ask the admin to turn it on."));
    return;
  }
  next();
};

const IMAGE_MAX = 8 * 1024 * 1024;
const PDF_MAX = 500 * 1024 * 1024;
const commitSchema = z.object({
  previewId: z.uuid(),
  /** Examiner-entered registration — overrides the bubble read before save. */
  rollNo: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z
      .string()
      .trim()
      .regex(/^\d{7}$/, "Registration number must be 7 digits")
      .optional(),
  ),
});

const readImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMAGE_MAX, files: 1 },
  fileFilter: (_req, file, done) => {
    if (
      !/^image\/(jpeg|jpg|png|webp|heic|heif)/i.test(file.mimetype) &&
      !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.originalname)
    ) {
      done(new AppError(400, "Only JPG, PNG, or HEIC OMR photos"));
      return;
    }
    done(null, true);
  },
}).single("file");

/** Large class PDFs land on disk immediately — never held as one giant Buffer in the API process. */
const readPdf = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, done) => {
      const dir = omrUploadDir();
      mkdirSync(dir, { recursive: true });
      done(null, dir);
    },
    filename: (_req, _file, done) => done(null, `${randomUUID()}.pdf`),
  }),
  limits: { fileSize: PDF_MAX, files: 1 },
  fileFilter: (_req, file, done) => {
    if (
      !/^application\/pdf$/i.test(file.mimetype) &&
      !/\.pdf$/i.test(file.originalname)
    ) {
      done(new AppError(400, "Upload a PDF of OMR sheets"));
      return;
    }
    done(null, true);
  },
}).single("file");

const cornersSchema = z
  .array(z.tuple([z.number().min(-0.05).max(1.05), z.number().min(-0.05).max(1.05)]))
  .length(4);

/** Phone scanner sends the confirmed sheet corners as JSON; anything else falls back to auto-detect. */
function parseCorners(raw: unknown) {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed = cornersSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function omrRouter(contextOf: (res: Response) => scanService.ScanContext) {
  const router = Router();
  router.get("/", async (_req, res) => {
    sendSuccess(res, await scanService.listScans(contextOf(res)));
  });
  router.post("/preview", omrScanRateLimit, readImage, async (req, res) => {
    const file = req.file;
    if (!file?.buffer) throw new AppError(400, "Attach an OMR sheet image");
    const body = req.body as {
      rollNo?: string;
      testId?: string;
      schoolId?: string;
      schoolKeyId?: string;
      answerKeyId?: string;
      examPattern?: string;
      studentName?: string;
      sectionId?: string;
      classLevel?: string;
      programCode?: string;
      flat?: string;
      upright?: string;
      corners?: string;
    };
    const flatFlag = typeof body?.flat === "string" ? body.flat.trim().toLowerCase() : "";
    const uprightFlag = typeof body?.upright === "string" ? body.upright.trim().toLowerCase() : "";
    const classRaw = typeof body?.classLevel === "string" ? body.classLevel.trim() : "";
    const classLevel = /^\d{1,2}$/.test(classRaw) ? Number(classRaw) : undefined;
    const pick = (...sources: unknown[]) =>
      sources
        .flatMap((value) => (Array.isArray(value) ? value : [value]))
        .map((value) => (typeof value === "string" ? value.trim() : ""))
        .find(Boolean) ?? "";
    sendSuccess(
      res,
      await scanService.previewScan(contextOf(res), file.buffer, file.originalname, {
        // Only forward rollNo when the client sent it — omit = read bubbles;
        // "" = empty-reg walk-in (shared blank). Never default missing to "".
        rollNo: typeof body?.rollNo === "string" ? body.rollNo : undefined,
        testId: pick(body?.testId, req.query?.testId, req.get("x-test-id")),
        schoolId: typeof body?.schoolId === "string" ? body.schoolId : "",
        schoolKeyId: pick(body?.schoolKeyId, req.query?.schoolKeyId, req.get("x-school-key-id")),
        answerKeyId: pick(body?.answerKeyId, req.query?.answerKeyId, req.get("x-answer-key-id")),
        examPattern: pick(body?.examPattern, req.query?.examPattern, req.get("x-exam-pattern")),
        studentName: typeof body?.studentName === "string" ? body.studentName : "",
        sectionId: typeof body?.sectionId === "string" ? body.sectionId : "",
        classLevel,
        programCode: typeof body?.programCode === "string" ? body.programCode : "",
        // Failed PDF page recovery — page JPEGs are already flat (same as batch read).
        flat: flatFlag === "1" || flatFlag === "true",
        // Scan-time thumb is already rotated — skip another upright pass on save.
        upright: uprightFlag === "1" || uprightFlag === "true",
        corners: parseCorners(body?.corners),
      }),
    );
  });
  /** Store the PDF and start reading every page in the background; poll /batches/:batchId for sheets. */
  router.post("/split-pdf", omrScanRateLimit, readPdf, async (req, res) => {
    const file = req.file;
    if (!file?.path) throw new AppError(400, "Attach a PDF of OMR sheets");
    const pick = (...sources: unknown[]) =>
      sources
        .flatMap((value) => (Array.isArray(value) ? value : [value]))
        .map((value) => (typeof value === "string" ? value.trim() : ""))
        .find(Boolean) ?? "";
    const testId = pick(req.body?.testId, req.query?.testId, req.get("x-test-id"));
    const examPattern = pick(req.body?.examPattern, req.query?.examPattern, req.get("x-exam-pattern"));
    const schoolKeyId = pick(
      req.body?.schoolKeyId,
      req.query?.schoolKeyId,
      req.get("x-school-key-id"),
    );
    const answerKeyId = pick(
      req.body?.answerKeyId,
      req.query?.answerKeyId,
      req.get("x-answer-key-id"),
    );
    sendSuccess(
      res,
      await scanService.registerOmrPdf(
        contextOf(res),
        file.path,
        file.originalname,
        {
          testId,
          examPattern,
          schoolKeyId: schoolKeyId || undefined,
          answerKeyId: answerKeyId || undefined,
        },
        file.size,
      ),
    );
  });
  router.get("/batches/active", (_req, res) => {
    sendSuccess(res, scanService.activePdfBatch(contextOf(res)));
  });
  router.get("/batches/:batchId", (req, res) => {
    const batchId = z.uuid().parse(req.params.batchId);
    const from = z.coerce.number().int().min(0).max(MAX_PDF_PAGES).catch(0).parse(req.query.from);
    sendSuccess(res, scanService.pdfBatchStatus(contextOf(res), batchId, from));
  });
  router.get("/batches/:batchId/pages/:page/image", async (req, res) => {
    const batchId = z.uuid().parse(req.params.batchId);
    const page = z.coerce.number().int().min(1).max(MAX_PDF_PAGES).parse(req.params.page);
    sendFile(res, await scanService.getPdfBatchPageImage(contextOf(res), batchId, page), "image/jpeg");
  });
  /** Bind reg/name onto a page already scored at scan — no bubble re-read. */
  router.post(
    "/batches/:batchId/pages/:page/recover",
    validate(
      z.object({
        rollNo: z.string().optional(),
        studentName: z.string().optional(),
        schoolId: z.uuid().optional(),
        sectionId: z.uuid().optional(),
        classLevel: z.number().int().min(1).max(12).optional(),
        programCode: z.string().trim().max(32).optional(),
      }),
    ),
    async (req, res) => {
      const batchId = z.uuid().parse(req.params.batchId);
      const page = z.coerce.number().int().min(1).max(MAX_PDF_PAGES).parse(req.params.page);
      const body = req.body as {
        rollNo?: string;
        studentName?: string;
        schoolId?: string;
        sectionId?: string;
        classLevel?: number;
        programCode?: string;
      };
      sendSuccess(
        res,
        await scanService.recoverPdfPage(contextOf(res), batchId, page, {
          rollNo: body.rollNo,
          studentName: body.studentName,
          schoolId: body.schoolId,
          sectionId: body.sectionId,
          classLevel: body.classLevel,
          programCode: body.programCode,
        }),
      );
    },
  );
  router.post(
    "/previews/:previewId/bind",
    validate(
      z.object({
        rollNo: z.string().optional(),
        studentName: z.string().optional(),
        schoolId: z.uuid().optional(),
        sectionId: z.uuid().optional(),
        classLevel: z.number().int().min(1).max(12).optional(),
        programCode: z.string().trim().max(32).optional(),
      }),
    ),
    async (req, res) => {
      const previewId = z.uuid().parse(req.params.previewId);
      const body = req.body as {
        rollNo?: string;
        studentName?: string;
        schoolId?: string;
        sectionId?: string;
        classLevel?: number;
        programCode?: string;
      };
      sendSuccess(
        res,
        await scanService.bindPendingIdentity(contextOf(res), previewId, {
          rollNo: body.rollNo,
          studentName: body.studentName,
          schoolId: body.schoolId,
          sectionId: body.sectionId,
          classLevel: body.classLevel,
          programCode: body.programCode,
        }),
      );
    },
  );
  router.delete("/batches/:batchId", (req, res) => {
    sendSuccess(res, scanService.dismissPdfBatch(contextOf(res), z.uuid().parse(req.params.batchId)));
  });
  router.get("/previews/:previewId/image", async (req, res) => {
    const previewId = z.uuid().parse(req.params.previewId);
    sendFile(
      res,
      await scanService.getPreviewImage(contextOf(res), previewId, kindSchema.parse(req.query.kind)),
      "image/jpeg",
    );
  });
  router.post(
    "/commit-many",
    validate(z.object({ previewIds: z.array(z.uuid()).min(1).max(scanService.COMMIT_MANY_MAX) })),
    async (req, res) => {
      sendSuccess(res, await scanService.commitScans(contextOf(res), (req.body as { previewIds: string[] }).previewIds));
    },
  );
  router.post("/commit", validate(commitSchema), async (req, res) => {
    const body = req.body as { previewId: string; rollNo?: string };
    sendSuccess(
      res,
      await scanService.commitScan(contextOf(res), body.previewId, {
        rollNo: body.rollNo,
      }),
      201,
    );
  });
  router.get("/check-test/:testId", async (req, res) => {
    const testId = z
      .string()
      .trim()
      .regex(/^\d{6,7}$/, "Test ID must be 6 or 7 digits")
      .parse(req.params.testId);
    sendSuccess(res, await scanService.checkTestId(contextOf(res), testId));
  });
  router.get("/class", async (req, res) => {
    sendSuccess(res, await scanService.listClassScans(contextOf(res), classFilterSchema.parse(req.query)));
  });
  /** Zip of per-student PDFs — unpacks to school-class-sec-scannedomrs/ (all browsers). */
  router.get("/class/pdf", async (req, res) => {
    const file = await scanService.getClassScansPdf(
      contextOf(res),
      classFilterSchema.parse(req.query),
      kindSchema.parse(req.query.kind),
    );
    sendFile(res, file, "application/zip");
  });
  router.get("/:id/image", async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const file = await scanService.getScanImage(contextOf(res), id, kindSchema.parse(req.query.kind));
    sendFile(res, file, "image/jpeg");
  });
  router.get("/:id/pdf", async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const file = await scanService.getScanPdf(contextOf(res), id, kindSchema.parse(req.query.kind));
    sendFile(res, file, "application/pdf");
  });
  router.get("/:id", async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    sendSuccess(res, await scanService.getScan(contextOf(res), id));
  });
  return router;
}

const classFilterSchema = z.object({
  schoolId: z.uuid(),
  testNumber: z.coerce.number().int().min(1).max(99),
  classLevel: z.coerce.number().int().min(1).max(12),
  program: z.string().trim().max(64).optional().transform((value) => value || undefined),
});

const kindSchema = z.enum(["preview", "raw"]).catch("preview");

function sendFile(res: Response, file: { data: Buffer; fileName: string }, type: string) {
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Length", String(file.data.length));
  res.setHeader("Content-Disposition", `inline; filename="${file.fileName}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.end(file.data);
}

export const adminOmScanRouter = Router();
adminOmScanRouter.use(requireAdmin);
adminOmScanRouter.use(
  omrRouter((res) => {
    const admin = res.locals.admin as { id: string };
    return { kind: "admin", adminId: admin.id };
  }),
);

export const schoolOmScanRouter = Router();
schoolOmScanRouter.use(requireSchool);
schoolOmScanRouter.use(requireSchoolOmrEnabled);
schoolOmScanRouter.use(omrRouter((res) => ({ kind: "school", school: res.locals.school as SchoolAccountDto })));

export const teacherOmScanRouter = Router();
teacherOmScanRouter.use(requireTeacher);
teacherOmScanRouter.use(requireTeacherOmrEnabled);
teacherOmScanRouter.use(omrRouter((res) => ({ kind: "teacher", teacher: res.locals.teacher as TeacherAccountDto })));

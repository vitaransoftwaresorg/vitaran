import { prisma } from "../config/database.js";
import * as headOfficeRepository from "../repositories/head-office.repository.js";
import * as programRepository from "../repositories/program.repository.js";
import * as schoolRepository from "../repositories/school.repository.js";
import type {
  SchoolOptionRow,
  SchoolSessionRow,
  SchoolSummaryRow,
  SchoolWithPrograms,
} from "../repositories/school.repository.js";
import * as teacherRepository from "../repositories/teacher.repository.js";
import { SchoolType } from "../generated/prisma/enums.js";
import type {
  AccountAvailabilityQuery,
  CodeAvailabilityQuery,
  CreateSchoolInput,
  ListSchoolOptionsQuery,
  ListSchoolsQuery,
  SchoolProgramInput,
  UpdateSchoolInput,
} from "../schemas/school.schema.js";
import { AppError } from "../utils/app-error.js";
import { logger } from "../utils/logger.js";
import { notifyContentChanged } from "../utils/content-events.js";
import { hashPassword, verifyPassword } from "../utils/password.js";
import { decryptSecret, encryptSecret } from "../utils/secret-box.js";
import { sendSchoolCredentialsEmail } from "./mail.service.js";
import { deleteObject, getObject, replaceObject } from "./object-storage.js";
import {
  realignSchoolRosterToOfferings,
  type OfferingSnapshot,
} from "./roster-lifecycle.js";
import * as schoolStudentResourceService from "./school-student-resource.service.js";

const KIND = "schools" as const;

export type SchoolProgramClassDto = {
  classLevel: number;
  subjects: string[];
};

export type SchoolProgramDto = {
  programId: string;
  programCode: string;
  programName: string;
  type: SchoolWithPrograms["type"];
  year: number;
  classFrom: number;
  classTo: number;
  catalogSubjects: string[];
  classes: SchoolProgramClassDto[];
};

export type SchoolSummaryDto = {
  id: string;
  code: string;
  name: string;
  board: SchoolWithPrograms["board"];
  type: SchoolWithPrograms["type"];
  status: SchoolWithPrograms["status"];
  contactName: string;
  contactEmail: string;
  city: string;
  state: string;
  createdAt: string;
  hasLogo: boolean;
};

export type SchoolOptionDto = {
  id: string;
  name: string;
  code: string;
  type: SchoolWithPrograms["type"];
  programs: string[];
  programLabels: Record<string, string>;
  offerings: {
    code: string;
    name: string;
    type: SchoolWithPrograms["type"];
    classLevels: number[];
  }[];
  hasLogo: boolean;
};

export type SchoolDto = SchoolSummaryDto & {
  principalName: string | null;
  contactPhone: string;
  addressLine: string;
  pincode: string;
  studentStrength: number | null;
  notes: string | null;
  accountEmail: string | null;
  accountPhone: string | null;
  headOfficeId: string | null;
  teacherResourceSourceSchoolId: string | null;
  /** When false, report/rank cards and school PDFs omit Vitaran Learning branding. */
  useVitaranBranding: boolean;
  schoolPrograms: SchoolProgramDto[];
  /** Convenience: catalog codes the school is enrolled in. */
  programCodes: string[];
  updatedAt: string;
};

export type SchoolDetailDto = SchoolDto & { password: string | null };

export const toSchoolRef = ({ id, name, code }: { id: string; name: string; code: string }) => ({
  id,
  name,
  code,
});

async function assertSchoolCodeAvailable(code: string, excludeId?: string) {
  const taken = await schoolRepository.findSchoolByCode(code, excludeId);
  if (taken) {
    throw new AppError(409, "School ID already in use", [
      { path: ["code"], message: "This school ID is already used" },
    ]);
  }
  return code.trim();
}

async function assertHeadOfficeExists(headOfficeId: string) {
  const office = await prisma.headOffice.findUnique({
    where: { id: headOfficeId },
    select: { id: true, useVitaranBranding: true },
  });
  if (!office) {
    throw new AppError(400, "Head office not found", [
      { path: ["headOfficeId"], message: "Select a valid head office" },
    ]);
  }
  return office;
}

async function assertTeacherResourceSourceSchool(
  sourceSchoolId: string,
  options: { schoolId?: string; schoolType: SchoolType },
) {
  if (options.schoolType !== SchoolType.CUSTOMIZED) {
    throw new AppError(400, "Only customized schools can reuse teacher resources", [
      {
        path: ["teacherResourceSourceSchoolId"],
        message: "Only customized schools can reuse another school's teacher resources",
      },
    ]);
  }
  if (options.schoolId && sourceSchoolId === options.schoolId) {
    throw new AppError(400, "A school cannot reuse its own teacher resources", [
      {
        path: ["teacherResourceSourceSchoolId"],
        message: "Select a different customized school",
      },
    ]);
  }
  const source = await prisma.school.findUnique({
    where: { id: sourceSchoolId },
    select: { id: true, type: true },
  });
  if (!source || source.type !== SchoolType.CUSTOMIZED) {
    throw new AppError(400, "Source school not found", [
      {
        path: ["teacherResourceSourceSchoolId"],
        message: "Select a valid customized school",
      },
    ]);
  }
}

function toSchoolPrograms(school: SchoolWithPrograms): SchoolProgramDto[] {
  return school.schoolPrograms.map((row) => ({
    programId: row.programId,
    programCode: row.program.code,
    programName: row.program.name,
    type: row.program.type,
    year: row.program.year,
    classFrom: row.program.classFrom,
    classTo: row.program.classTo,
    catalogSubjects: row.program.subjects,
    classes: row.classes.map((cls) => ({
      classLevel: cls.classLevel,
      subjects: cls.subjects,
    })),
  }));
}

export function toSchoolSummaryDto(school: SchoolSummaryRow): SchoolSummaryDto {
  return {
    id: school.id,
    code: school.code,
    name: school.name,
    board: school.board,
    type: school.type,
    status: school.status,
    contactName: school.contactName,
    contactEmail: school.contactEmail,
    city: school.city,
    state: school.state,
    createdAt: school.createdAt.toISOString(),
    hasLogo: Boolean(school.logoMimeType),
  };
}

export function toSchoolOptionDto(school: SchoolOptionRow): SchoolOptionDto {
  const offerings = school.schoolPrograms.map((row) => ({
    code: row.program.code,
    name: row.program.name,
    type: row.program.type,
    classLevels: row.classes.map((cls) => cls.classLevel),
  }));
  return {
    id: school.id,
    name: school.name,
    code: school.code,
    type: school.type,
    programs: offerings.map((row) => row.code),
    programLabels: Object.fromEntries(offerings.map((row) => [row.code, row.name])),
    offerings,
    hasLogo: Boolean(school.logoMimeType),
  };
}

export function toSchoolDto(school: SchoolWithPrograms): SchoolDto {
  const schoolPrograms = toSchoolPrograms(school);
  return {
    ...toSchoolSummaryDto(school),
    principalName: school.principalName,
    contactPhone: school.contactPhone,
    addressLine: school.addressLine,
    pincode: school.pincode,
    studentStrength: school.studentStrength,
    notes: school.notes,
    accountEmail: school.accountEmail,
    accountPhone: school.accountPhone,
    headOfficeId: school.headOfficeId,
    teacherResourceSourceSchoolId: school.teacherResourceSourceSchoolId,
    useVitaranBranding: school.useVitaranBranding,
    schoolPrograms,
    programCodes: schoolPrograms.map((row) => row.programCode),
    updatedAt: school.updatedAt.toISOString(),
  };
}

export type SchoolAccountDto = Omit<SchoolDto, "notes">;

export function toSchoolAccountDto(school: SchoolWithPrograms): SchoolAccountDto {
  const { notes, ...rest } = toSchoolDto(school);
  void notes;
  return rest;
}

/** Nav + offerings for school portal session. No address, phones, or notes. */
export function toSchoolSessionAccountDto(school: SchoolSessionRow): SchoolAccountDto {
  const schoolPrograms: SchoolProgramDto[] = school.schoolPrograms.map((row) => ({
    programId: row.programId,
    programCode: row.program.code,
    programName: row.program.name,
    type: row.program.type,
    year: row.program.year,
    classFrom: row.program.classFrom,
    classTo: row.program.classTo,
    catalogSubjects: row.program.subjects,
    classes: row.classes.map((cls) => ({
      classLevel: cls.classLevel,
      subjects: cls.subjects,
    })),
  }));
  return {
    id: school.id,
    code: school.code,
    name: school.name,
    board: school.board,
    type: school.type,
    status: school.status,
    principalName: null,
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    addressLine: "",
    city: "",
    state: "",
    pincode: "",
    studentStrength: null,
    accountEmail: school.accountEmail,
    accountPhone: null,
    headOfficeId: null,
    teacherResourceSourceSchoolId: null,
    useVitaranBranding: school.useVitaranBranding,
    schoolPrograms,
    programCodes: schoolPrograms.map((row) => row.programCode),
    hasLogo: Boolean(school.logoMimeType),
    createdAt: school.createdAt.toISOString(),
    updatedAt: school.updatedAt.toISOString(),
  };
}

async function sealPassword(password: string) {
  return {
    passwordHash: await hashPassword(password),
    passwordEncrypted: encryptSecret(password),
  };
}

async function passwordChanged(id: string, password: string) {
  const current = await schoolRepository.findSchoolById(id);
  if (!current?.passwordHash || !current.passwordEncrypted) return true;
  return !(await verifyPassword(password, current.passwordHash));
}

export async function getAccountAvailability({ email, excludeId }: AccountAvailabilityQuery) {
  const [usedBySchool, usedByOffice] = await Promise.all([
    schoolRepository.isEmailUsedByOtherSchool(email, excludeId),
    headOfficeRepository.isEmailUsedByOtherHeadOffice(email),
  ]);
  return { emailTaken: usedBySchool || usedByOffice };
}

export async function getCodeAvailability({ code, excludeId }: CodeAvailabilityQuery) {
  return { codeTaken: Boolean(await schoolRepository.findSchoolByCode(code, excludeId)) };
}

async function assertAccountAvailable(
  account: { accountEmail?: string; accountPhone?: string; contactEmail?: string },
  excludeId?: string,
) {
  const issues: { path: string[]; message: string }[] = [];

  for (const field of ["accountEmail", "contactEmail"] as const) {
    const email = account[field];
    if (!email) continue;
    if (await schoolRepository.isEmailUsedByOtherSchool(email, excludeId)) {
      issues.push({ path: [field], message: "Email already exists" });
      continue;
    }
    if (await headOfficeRepository.isEmailUsedByOtherHeadOffice(email)) {
      issues.push({ path: [field], message: "This email is already used by a head office" });
    }
  }

  const conflicts = await schoolRepository.findAccountConflicts(
    { accountPhone: account.accountPhone },
    excludeId,
  );
  if (account.accountPhone && conflicts.some((c) => c.accountPhone === account.accountPhone)) {
    issues.push({ path: ["accountPhone"], message: "This login phone is already used by another school." });
  }

  if (issues.length > 0) {
    throw new AppError(409, "These login details are already in use", issues);
  }
}

/** Drop customized catalog programs that no school still uses (legacy per-school programs). */
async function deleteOrphanedCustomizedPrograms(programIds: string[]) {
  for (const programId of [...new Set(programIds)]) {
    const catalog = await programRepository.findProgramById(programId);
    if (!catalog || catalog.type !== SchoolType.CUSTOMIZED) continue;
    const stillEnrolled = await schoolRepository.countSchoolsEnrolledInProgram(programId);
    if (stillEnrolled > 0) continue;
    try {
      await programRepository.deleteProgram(programId);
    } catch {
      // Still referenced elsewhere (students/sections) — leave the catalog row.
    }
  }
}

/**
 * Regular schools → regular catalog only.
 * Customized schools → regular catalog enrolments only (no per-school catalog program).
 */
async function offeringsForSchoolType(type: SchoolType, programs: SchoolProgramInput[]) {
  const matched: SchoolProgramInput[] = [];
  for (const row of programs) {
    const catalog = await programRepository.findProgramById(row.programId);
    if (!catalog) {
      throw new AppError(400, "Unknown program", [
        { path: ["programs"], message: "Select a valid program" },
      ]);
    }
    if (type === SchoolType.CUSTOMIZED) {
      if (catalog.type === SchoolType.REGULAR) matched.push(row);
      continue;
    }
    if (catalog.type === type) matched.push(row);
  }
  return matched;
}

/** Offerings must stay inside each catalog program's class range and subject list. */
async function assertProgramOfferings(programs: SchoolProgramInput[]) {
  for (const row of programs) {
    const catalog = await programRepository.findProgramById(row.programId);
    if (!catalog) {
      throw new AppError(400, "Unknown program", [
        { path: ["programs"], message: "Select a valid program" },
      ]);
    }
    const allowedSubjects = new Set(catalog.subjects);
    for (const cls of row.classes) {
      if (cls.classLevel < catalog.classFrom || cls.classLevel > catalog.classTo) {
        throw new AppError(400, "Class is outside the program range", [
          {
            path: ["programs"],
            message: `Class ${cls.classLevel} is outside ${catalog.name} (${catalog.classFrom}–${catalog.classTo})`,
          },
        ]);
      }
      for (const subject of cls.subjects) {
        if (!allowedSubjects.has(subject)) {
          throw new AppError(400, "Subject is not part of this program", [
            { path: ["programs"], message: `${subject} is not offered in ${catalog.name}` },
          ]);
        }
      }
    }
  }
}

export async function listSchools(query: ListSchoolsQuery) {
  const { items, total } = await schoolRepository.findSchools(query);

  return {
    items: items.map(toSchoolSummaryDto),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

export async function listSchoolOptions(query: ListSchoolOptionsQuery) {
  const items = await schoolRepository.findSchoolOptions(query);
  return items.map(toSchoolOptionDto);
}

export async function getSchool(id: string): Promise<SchoolDetailDto> {
  const school = await schoolRepository.findSchoolById(id);
  if (!school) throw new AppError(404, "School not found");

  return {
    ...toSchoolDto(school),
    password: school.passwordEncrypted ? decryptSecret(school.passwordEncrypted) : null,
  };
}

export async function createSchool({
  password,
  programs,
  customProgram: _customProgram,
  code,
  headOfficeId,
  teacherResourceSourceSchoolId,
  ...input
}: CreateSchoolInput) {
  await assertAccountAvailable(input);
  // Customized schools enrol in regular catalog programs only — never create a LearningProgram.
  const offerings = await offeringsForSchoolType(input.type, programs);
  await assertProgramOfferings(offerings);
  const schoolCode = await assertSchoolCodeAvailable(code);
  const headOffice = headOfficeId ? await assertHeadOfficeExists(headOfficeId) : null;
  if (teacherResourceSourceSchoolId) {
    await assertTeacherResourceSourceSchool(teacherResourceSourceSchoolId, {
      schoolType: input.type,
    });
  }

  // Linked head offices own the branding switch for their schools.
  const useVitaranBranding = headOffice ? headOffice.useVitaranBranding : input.useVitaranBranding;

  const school = toSchoolDto(
    await schoolRepository.createSchool({
      ...input,
      useVitaranBranding,
      code: schoolCode,
      programs: offerings,
      ...(headOfficeId ? { headOffice: { connect: { id: headOfficeId } } } : {}),
      ...(teacherResourceSourceSchoolId
        ? {
            teacherResourceSourceSchool: {
              connect: { id: teacherResourceSourceSchoolId },
            },
          }
        : {}),
      ...(await sealPassword(password)),
    }),
  );

  if (school.accountEmail) {
    await sendSchoolCredentialsEmail({
      to: school.accountEmail,
      schoolName: school.name,
      loginEmail: school.accountEmail,
      loginPhone: school.accountPhone,
      password,
      reason: "created",
      useVitaranBranding: school.useVitaranBranding,
    });
  }

  notifyContentChanged({ kind: KIND, schoolId: school.id });
  return school;
}

export async function updateSchool(
  id: string,
  {
    password,
    programs,
    customProgram: _customProgram,
    code,
    headOfficeId,
    teacherResourceSourceSchoolId,
    ...input
  }: UpdateSchoolInput,
) {
  await assertAccountAvailable(input, id);
  const current = await schoolRepository.findSchoolById(id);
  if (!current) throw new AppError(404, "School not found");

  const nextType = input.type ?? current.type;
  // Customized schools keep regular catalog enrolments only — never create/update a LearningProgram.
  let offerings = programs;
  if (programs) {
    offerings = await offeringsForSchoolType(nextType, programs);
    await assertProgramOfferings(offerings);
  }

  const seal = password && (await passwordChanged(id, password));
  const schoolCode = code !== undefined ? await assertSchoolCodeAvailable(code, id) : undefined;
  const nextHeadOfficeId =
    headOfficeId !== undefined ? headOfficeId : current.headOfficeId;
  const headOffice = nextHeadOfficeId ? await assertHeadOfficeExists(nextHeadOfficeId) : null;
  if (teacherResourceSourceSchoolId) {
    await assertTeacherResourceSourceSchool(teacherResourceSourceSchoolId, {
      schoolId: id,
      schoolType: nextType,
    });
  } else if (
    teacherResourceSourceSchoolId === null &&
    nextType !== SchoolType.CUSTOMIZED &&
    current.teacherResourceSourceSchoolId
  ) {
    // Clearing when switching away from customized is fine via null below.
  } else if (
    teacherResourceSourceSchoolId === undefined &&
    current.teacherResourceSourceSchoolId &&
    nextType !== SchoolType.CUSTOMIZED
  ) {
    // Drop reuse link when school is no longer customized.
  }

  const clearSourceOnTypeChange =
    nextType !== SchoolType.CUSTOMIZED && Boolean(current.teacherResourceSourceSchoolId);
  const nextSourceId = clearSourceOnTypeChange
    ? null
    : teacherResourceSourceSchoolId;

  // Stay aligned with the linked head office's branding toggle.
  const useVitaranBranding = headOffice
    ? headOffice.useVitaranBranding
    : input.useVitaranBranding;

  const previousOfferings: OfferingSnapshot[] | null = offerings
    ? current.schoolPrograms.map((row) => ({
        programId: row.programId,
        programCode: row.program.code,
        programName: row.program.name,
        classLevels: row.classes.map((cls) => cls.classLevel),
      }))
    : null;
  const previousCustomProgramIds = current.schoolPrograms
    .filter((row) => row.program.type === SchoolType.CUSTOMIZED)
    .map((row) => row.programId);

  const school = await schoolRepository.updateSchool(id, {
    ...input,
    ...(useVitaranBranding !== undefined ? { useVitaranBranding } : {}),
    ...(schoolCode !== undefined ? { code: schoolCode } : {}),
    ...(offerings ? { programs: offerings } : {}),
    ...(headOfficeId !== undefined
      ? headOfficeId
        ? { headOffice: { connect: { id: headOfficeId } } }
        : { headOffice: { disconnect: true } }
      : {}),
    ...(nextSourceId !== undefined
      ? nextSourceId
        ? {
            teacherResourceSourceSchool: {
              connect: { id: nextSourceId },
            },
          }
        : { teacherResourceSourceSchool: { disconnect: true } }
      : {}),
    ...(seal && password ? await sealPassword(password) : {}),
  });

  if (previousOfferings && offerings) {
    const nextOfferings: OfferingSnapshot[] = school.schoolPrograms.map((row) => ({
      programId: row.programId,
      programCode: row.program.code,
      programName: row.program.name,
      classLevels: row.classes.map((cls) => cls.classLevel),
    }));
    await realignSchoolRosterToOfferings(id, previousOfferings, nextOfferings);
    // Remove teacher-resource PDFs for dropped programs/classes.
    await schoolStudentResourceService.pruneSchoolStudentResourcesOutsideOfferings(
      id,
      nextOfferings.map((row) => ({
        programCode: row.programCode,
        classLevels: row.classLevels,
      })),
    );
    await deleteOrphanedCustomizedPrograms(previousCustomProgramIds);
  }

  if (programs) {
    await teacherRepository.pruneAssignmentsOutsideSchoolOfferings(id);
  }

  const dto = toSchoolDto(school);

  // Admin sets a new password → school receives it by email (forgot-password flow).
  if (seal && password && dto.accountEmail) {
    await sendSchoolCredentialsEmail({
      to: dto.accountEmail,
      schoolName: dto.name,
      loginEmail: dto.accountEmail,
      loginPhone: dto.accountPhone,
      password,
      reason: "password-reset",
      useVitaranBranding: dto.useVitaranBranding,
    });
  }

  notifyContentChanged({ kind: KIND, schoolId: id });
  // Catalog / class remap — school + teacher dashboards subscribe to these kinds.
  if (programs) {
    notifyContentChanged({ kind: "programs", schoolId: id });
    notifyContentChanged({ kind: "sections", schoolId: id });
  }
  return dto;
}

export async function deleteSchool(id: string): Promise<void> {
  await schoolRepository.deleteSchool(id);
  notifyContentChanged({ kind: KIND, schoolId: id });
}

/** Admin resends the current login email + password to the school account email. */
export async function sendSchoolCredentials(id: string) {
  const school = await getSchool(id);
  if (!school.accountEmail) {
    throw new AppError(400, "This school has no login email");
  }
  if (!school.password) {
    throw new AppError(400, "Set a password before sending credentials");
  }

  const sent = await sendSchoolCredentialsEmail({
    to: school.accountEmail,
    schoolName: school.name,
    loginEmail: school.accountEmail,
    loginPhone: school.accountPhone,
    password: school.password,
    reason: "resend",
    useVitaranBranding: school.useVitaranBranding,
  });
  if (!sent) {
    throw new AppError(502, "Could not send the email. Check SMTP settings and try again.");
  }
  return { ok: true as const, to: school.accountEmail };
}

/** Admin sets a new password and emails it to the school (forgot-password flow). */
export async function resetSchoolPassword(id: string, password: string) {
  const current = await schoolRepository.findSchoolById(id);
  if (!current) throw new AppError(404, "School not found");
  if (!current.accountEmail) {
    throw new AppError(400, "This school has no login email");
  }

  await schoolRepository.updateSchool(id, await sealPassword(password));

  const sent = await sendSchoolCredentialsEmail({
    to: current.accountEmail,
    schoolName: current.name,
    loginEmail: current.accountEmail,
    loginPhone: current.accountPhone,
    password,
    reason: "password-reset",
    useVitaranBranding: current.useVitaranBranding,
  });
  if (!sent) {
    throw new AppError(502, "Password was saved but the email could not be sent. Try Send credentials.");
  }
  return { ok: true as const, to: current.accountEmail };
}

/** Update the school portal login email (account email). */
export async function updateSchoolLoginEmail(id: string, accountEmail: string) {
  const current = await schoolRepository.findSchoolById(id);
  if (!current) throw new AppError(404, "School not found");
  const email = accountEmail.trim().toLowerCase();
  await assertAccountAvailable({ accountEmail: email }, id);
  await schoolRepository.updateSchool(id, { accountEmail: email });
  return { ok: true as const, accountEmail: email };
}

export async function getSchoolStats() {
  const { recent, ...stats } = await schoolRepository.getSchoolStats();

  return {
    ...stats,
    inactive: stats.total - stats.active,
    recent: recent.map(toSchoolSummaryDto),
  };
}

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

export async function uploadSchoolLogo(
  id: string,
  file: { buffer: Buffer; mimetype: string; originalname: string; size: number },
) {
  const school = await schoolRepository.findSchoolById(id);
  if (!school) throw new AppError(404, "School not found");

  if (!LOGO_MIME.has(file.mimetype)) {
    throw new AppError(400, "Upload a PNG, JPEG, or WebP logo");
  }
  if (file.size <= 0 || file.size > LOGO_MAX_BYTES) {
    throw new AppError(400, "Logo must be under 2 MB");
  }

  const previous = await schoolRepository.findSchoolLogo(id);
  const logoData = await replaceObject(previous?.logoData, `schools/${id}/logo`, file.buffer, {
    fileName: file.originalname.slice(0, 255) || "logo",
    contentType: file.mimetype,
  });
  const updated = await schoolRepository.setSchoolLogo(id, {
    logoData,
    logoMimeType: file.mimetype,
    logoFileName: file.originalname.slice(0, 255) || "logo",
  });
  if (!updated) throw new AppError(404, "School not found");
  notifyContentChanged({ kind: KIND, schoolId: id });
  return {
    ...toSchoolDto(updated),
    password: updated.passwordEncrypted ? decryptSecret(updated.passwordEncrypted) : null,
  };
}

export async function getSchoolLogo(id: string) {
  const row = await schoolRepository.findSchoolLogo(id);
  if (!row?.logoData || !row.logoMimeType) {
    throw new AppError(404, "School logo not found");
  }
  // A logo that storage cannot serve falls back to the default avatar.
  const data = await getObject(row.logoData).catch((error: unknown) => {
    logger.warn(
      { schoolId: id, reason: error instanceof Error ? error.name : "unknown" },
      "Could not load school logo from storage",
    );
    return null;
  });
  if (!data) throw new AppError(404, "School logo not found");
  return {
    data,
    mimeType: row.logoMimeType,
    fileName: row.logoFileName ?? "logo",
  };
}

export async function deleteSchoolLogo(id: string) {
  const school = await schoolRepository.findSchoolById(id);
  if (!school) throw new AppError(404, "School not found");
  if (!school.logoMimeType) throw new AppError(404, "School logo not found");
  const previous = await schoolRepository.findSchoolLogo(id);
  await deleteObject(previous?.logoData);
  const updated = await schoolRepository.clearSchoolLogo(id);
  if (!updated) throw new AppError(404, "School not found");
  notifyContentChanged({ kind: KIND, schoolId: id });
  return {
    ...toSchoolDto(updated),
    password: updated.passwordEncrypted ? decryptSecret(updated.passwordEncrypted) : null,
  };
}

import { AdminOperatorStatus } from "../generated/prisma/enums.js";
import { prisma } from "../config/database.js";
import * as adminOperatorRepository from "../repositories/admin-operator.repository.js";
import * as headOfficeRepository from "../repositories/head-office.repository.js";
import * as schoolRepository from "../repositories/school.repository.js";
import * as teacherRepository from "../repositories/teacher.repository.js";
import type {
  LoginDiagnoseQueryInput,
  LoginDiagnoseResetInput,
} from "../schemas/login-diagnose.schema.js";
import { AppError } from "../utils/app-error.js";
import { hashPassword } from "../utils/password.js";
import { decryptSecret } from "../utils/secret-box.js";

export type LoginDiagnoseAccount = {
  type: LoginDiagnoseQueryInput["type"];
  id: string;
  name: string;
  email: string | null;
  code: string | null;
  phone: string | null;
  status: string;
  hasPassword: boolean;
  canResetSessions: boolean;
  note: string;
};

function looksLikeEmail(value: string) {
  return value.includes("@");
}

function looksLikePhone(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15;
}

async function bumpPasswordHash(passwordEncrypted: string | null | undefined) {
  const plain = passwordEncrypted ? decryptSecret(passwordEncrypted) : null;
  if (!plain) {
    throw new AppError(
      400,
      "No recoverable password on this account. Set a new password first, then reset sessions.",
    );
  }
  // New hash salt → JWT password version no longer matches → all devices signed out.
  return hashPassword(plain);
}

async function findSchool(query: string): Promise<LoginDiagnoseAccount | null> {
  const q = query.trim();
  let schoolId: string | null = null;

  if (looksLikeEmail(q)) {
    const row = await schoolRepository.findSchoolByAccount({ email: q.toLowerCase() });
    schoolId = row?.id ?? null;
  } else if (looksLikePhone(q)) {
    const row = await schoolRepository.findSchoolByAccount({ phone: q.replace(/\D/g, "") });
    schoolId = row?.id ?? null;
  }

  if (!schoolId) {
    const byCode = await schoolRepository.findSchoolByCode(q);
    schoolId = byCode?.id ?? null;
  }
  if (!schoolId) return null;

  const creds = await prisma.school.findUnique({
    where: { id: schoolId },
    select: {
      id: true,
      name: true,
      code: true,
      status: true,
      accountEmail: true,
      accountPhone: true,
      passwordHash: true,
      passwordEncrypted: true,
    },
  });
  if (!creds) return null;

  const canReset = Boolean(creds.passwordHash && creds.passwordEncrypted);
  return {
    type: "school",
    id: creds.id,
    name: creds.name,
    email: creds.accountEmail,
    code: creds.code,
    phone: creds.accountPhone,
    status: creds.status,
    hasPassword: canReset,
    canResetSessions: canReset,
    note: "School portal sessions are tied to the password version. Reset keeps the same password but signs everyone out.",
  };
}

async function findTeacher(query: string): Promise<LoginDiagnoseAccount | null> {
  const q = query.trim();
  const teacher =
    (looksLikeEmail(q)
      ? await teacherRepository.findTeacherByAccount({ email: q.toLowerCase() })
      : null) ||
    (looksLikePhone(q)
      ? await teacherRepository.findTeacherByAccount({ phone: q.replace(/\D/g, "") })
      : null);
  if (!teacher) return null;

  const canReset = Boolean(teacher.passwordHash && teacher.passwordEncrypted);
  return {
    type: "teacher",
    id: teacher.id,
    name: teacher.name,
    email: teacher.email,
    code: teacher.school?.code ?? null,
    phone: teacher.phone,
    status: teacher.status,
    hasPassword: canReset,
    canResetSessions: canReset,
    note: `Teacher at ${teacher.school?.name ?? "school"}. Reset keeps the same password but signs this teacher out on all devices.`,
  };
}

async function findHeadOffice(query: string): Promise<LoginDiagnoseAccount | null> {
  const q = query.trim();
  let office =
    (looksLikeEmail(q)
      ? await headOfficeRepository.findHeadOfficeByAccount({ email: q.toLowerCase() })
      : null) ||
    (looksLikePhone(q)
      ? await headOfficeRepository.findHeadOfficeByAccount({ phone: q.replace(/\D/g, "") })
      : null);

  if (!office) {
    const byCode =
      (await headOfficeRepository.findHeadOfficeByCode(q)) ||
      (await headOfficeRepository.findHeadOfficeByCode(q.toUpperCase()));
    if (byCode) office = await headOfficeRepository.findHeadOfficeForAuth(byCode.id);
  }
  if (!office) return null;

  const full = await headOfficeRepository.findHeadOfficeForAuth(office.id);
  if (!full) return null;

  const canReset = Boolean(full.passwordHash && full.passwordEncrypted);
  return {
    type: "head_office",
    id: full.id,
    name: full.name,
    email: full.accountEmail,
    code: full.code,
    phone: full.accountPhone,
    status: "ACTIVE",
    hasPassword: canReset,
    canResetSessions: canReset,
    note: "Head office sessions are tied to the password version. Reset keeps the same password but signs everyone out.",
  };
}

async function findAdminEmployee(query: string): Promise<LoginDiagnoseAccount | null> {
  const q = query.trim().toLowerCase();
  if (!looksLikeEmail(q)) {
    throw new AppError(400, "Search admin employees by email.");
  }
  const operator = await adminOperatorRepository.findAdminOperatorByEmail(q);
  if (!operator) return null;

  const canReset =
    operator.status === AdminOperatorStatus.ACTIVE &&
    Boolean(operator.passwordHash && operator.passwordEncrypted);

  return {
    type: "admin_employee",
    id: operator.id,
    name: operator.name,
    email: operator.email,
    code: null,
    phone: null,
    status: operator.status,
    hasPassword: Boolean(operator.passwordHash && operator.passwordEncrypted),
    canResetSessions: canReset,
    note:
      operator.status === AdminOperatorStatus.DISABLED
        ? "Login is disabled. Enable the employee under Employees, then reset sessions if needed."
        : "Employee admin sessions are tied to the password version. Reset keeps the same password but signs them out.",
  };
}

export async function diagnoseLogin(input: LoginDiagnoseQueryInput): Promise<LoginDiagnoseAccount> {
  const account =
    input.type === "school"
      ? await findSchool(input.query)
      : input.type === "teacher"
        ? await findTeacher(input.query)
        : input.type === "head_office"
          ? await findHeadOffice(input.query)
          : await findAdminEmployee(input.query);

  if (!account) {
    throw new AppError(404, "No account found for that search.");
  }
  return account;
}

export async function resetLoginSessions(input: LoginDiagnoseResetInput) {
  if (input.type === "school") {
    const school = await prisma.school.findUnique({
      where: { id: input.id },
      select: { id: true, name: true, passwordEncrypted: true },
    });
    if (!school) throw new AppError(404, "School not found");
    const nextHash = await bumpPasswordHash(school.passwordEncrypted);
    await schoolRepository.setSchoolPasswordHash(school.id, nextHash);
    return {
      ok: true as const,
      message: `Sessions cleared for ${school.name}. They can log in again with the same password.`,
    };
  }

  if (input.type === "teacher") {
    const teacher = await teacherRepository.findTeacherById(input.id);
    if (!teacher) throw new AppError(404, "Teacher not found");
    const nextHash = await bumpPasswordHash(teacher.passwordEncrypted);
    await teacherRepository.setTeacherPasswordHash(teacher.id, nextHash);
    return {
      ok: true as const,
      message: `Sessions cleared for ${teacher.name}. They can log in again with the same password.`,
    };
  }

  if (input.type === "head_office") {
    const office = await headOfficeRepository.findHeadOfficeForAuth(input.id);
    if (!office) throw new AppError(404, "Head office not found");
    const nextHash = await bumpPasswordHash(office.passwordEncrypted);
    await headOfficeRepository.setHeadOfficePasswordHash(office.id, nextHash);
    return {
      ok: true as const,
      message: `Sessions cleared for ${office.name}. They can log in again with the same password.`,
    };
  }

  const operator = await adminOperatorRepository.findAdminOperatorById(input.id);
  if (!operator) throw new AppError(404, "Admin employee not found");
  if (operator.status !== AdminOperatorStatus.ACTIVE) {
    throw new AppError(400, "Enable this employee before resetting sessions.");
  }
  const nextHash = await bumpPasswordHash(operator.passwordEncrypted);
  await adminOperatorRepository.updateAdminOperator(operator.id, { passwordHash: nextHash });
  return {
    ok: true as const,
    message: `Sessions cleared for ${operator.name}. They can log in again with the same password.`,
  };
}

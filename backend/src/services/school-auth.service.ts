import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { env } from "../config/env.js";
import { SchoolStatus } from "../generated/prisma/enums.js";
import * as schoolRepository from "../repositories/school.repository.js";
import type { SchoolWithPrograms } from "../repositories/school.repository.js";
import type { ChangePasswordInput, SchoolLoginInput } from "../schemas/auth.schema.js";
import { AppError } from "../utils/app-error.js";
import { hashPassword, passwordNeedsRehash, verifyPassword } from "../utils/password.js";
import { encryptSecret } from "../utils/secret-box.js";
import type { SchoolSessionRow } from "../repositories/school.repository.js";
import {
  toSchoolAccountDto,
  toSchoolSessionAccountDto,
  type SchoolAccountDto,
} from "./school.service.js";

const JWT_ALGORITHM = "HS256";
const JWT_ISSUER = "vitaran-api";
const JWT_AUDIENCE = "vitaran-school";
const SCHOOL_ROLE = "school";
const DAY_MS = 24 * 60 * 60 * 1000;

export type SchoolLoginResult = {
  token: string;
  expiresAt: string;
  school: SchoolAccountDto;
};

// Compared against when no school matches, so unknown accounts take as long as wrong passwords.
const dummyHash = hashPassword("vitaran-dummy-password");

function getSecret(): Uint8Array {
  if (!env.JWT_SECRET) {
    throw new AppError(503, "School authentication is not configured", undefined, false);
  }
  return new TextEncoder().encode(env.JWT_SECRET);
}

/** Changes whenever the password changes, which revokes previously issued tokens. */
function passwordVersion(passwordHash: string): string {
  return createHash("sha256").update(passwordHash).digest("base64url").slice(0, 16);
}

function parseIdentifier(identifier: string) {
  if (identifier.includes("@")) return { email: identifier };
  return { phone: identifier.replace(/[\s-]/g, "") };
}

export async function loginSchool(input: SchoolLoginInput): Promise<SchoolLoginResult> {
  const secret = getSecret();
  const school = await schoolRepository.findSchoolByAccount(parseIdentifier(input.identifier));

  const passwordMatches = await verifyPassword(
    input.password,
    school?.passwordHash ?? (await dummyHash),
  );

  if (!school?.passwordHash || !passwordMatches) {
    throw new AppError(401, "Invalid email, phone or password");
  }

  if (passwordNeedsRehash(school.passwordHash)) {
    school.passwordHash = await hashPassword(input.password);
    await schoolRepository.setSchoolPasswordHash(school.id, school.passwordHash);
  }

  return issueSchoolLogin(school, secret);
}

async function signSchoolToken(schoolId: string, passwordHash: string, secret: Uint8Array) {
  const expiresAt = new Date(Date.now() + env.SCHOOL_JWT_EXPIRES_IN_DAYS * DAY_MS);
  const token = await new SignJWT({
    role: SCHOOL_ROLE,
    pwv: passwordVersion(passwordHash),
  })
    .setProtectedHeader({ alg: JWT_ALGORITHM })
    .setSubject(schoolId)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(secret);
  return { token, expiresAt };
}

/** Password or Google — same JWT. Caller already proved the account. */
export async function issueSchoolLogin(
  school: SchoolWithPrograms,
  secret = getSecret(),
): Promise<SchoolLoginResult> {
  if (school.status !== SchoolStatus.ACTIVE) {
    throw new AppError(403, "This school account is inactive");
  }
  if (!school.passwordHash) {
    throw new AppError(401, "Invalid email, phone or password");
  }

  const { token, expiresAt } = await signSchoolToken(school.id, school.passwordHash, secret);
  return { token, expiresAt: expiresAt.toISOString(), school: toSchoolAccountDto(school) };
}

/** Head office (or other trusted caller) opens a school portal session. */
export async function issueSchoolSessionLogin(
  school: SchoolSessionRow,
  secret = getSecret(),
): Promise<SchoolLoginResult> {
  if (school.status !== SchoolStatus.ACTIVE) {
    throw new AppError(403, "This school account is inactive");
  }
  if (!school.passwordHash) {
    throw new AppError(400, "This school has no portal password yet");
  }

  const { token, expiresAt } = await signSchoolToken(school.id, school.passwordHash, secret);
  return {
    token,
    expiresAt: expiresAt.toISOString(),
    school: toSchoolSessionAccountDto(school),
  };
}

export async function verifySchoolToken(token: string): Promise<SchoolAccountDto> {
  const secret = getSecret();

  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    if (payload.role !== SCHOOL_ROLE || !payload.sub) {
      throw new Error("Not a school token");
    }

    const school = await schoolRepository.findSchoolSessionById(payload.sub);

    if (
      !school?.passwordHash ||
      school.status !== SchoolStatus.ACTIVE ||
      payload.pwv !== passwordVersion(school.passwordHash)
    ) {
      throw new Error("School session revoked");
    }

    return toSchoolSessionAccountDto(school);
  } catch (_error) {
    throw new AppError(401, "Invalid or expired session");
  }
}

/** School changes their own password while signed in. Returns a fresh token (pwv bump). */
export async function changeSchoolPassword(
  schoolId: string,
  input: ChangePasswordInput,
): Promise<SchoolLoginResult> {
  const school = await schoolRepository.findSchoolById(schoolId);
  if (!school?.passwordHash) {
    throw new AppError(400, "This school has no portal password yet");
  }
  if (!(await verifyPassword(input.currentPassword, school.passwordHash))) {
    throw new AppError(400, "Current password is incorrect");
  }
  if (input.currentPassword === input.newPassword) {
    throw new AppError(400, "New password must be different from the current password");
  }

  const passwordHash = await hashPassword(input.newPassword);
  await schoolRepository.updateSchool(schoolId, {
    passwordHash,
    passwordEncrypted: encryptSecret(input.newPassword),
  });

  const refreshed = await schoolRepository.findSchoolById(schoolId);
  if (!refreshed?.passwordHash) {
    throw new AppError(500, "Password was saved but the session could not be refreshed");
  }
  return issueSchoolLogin(refreshed);
}

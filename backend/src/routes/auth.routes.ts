import { Router } from "express";
import { getCurrentAdmin, login } from "../controllers/auth.controller.js";
import { googleLogin } from "../controllers/google-auth.controller.js";
import {
  requestForgotPasswordOtp,
  verifyForgotPasswordOtp,
} from "../controllers/forgot-password.controller.js";
import {
  getCurrentHeadOffice,
  headOfficeLogin,
} from "../controllers/head-office-auth.controller.js";
import {
  changeSchoolPasswordHandler,
  getCurrentSchool,
  schoolLogin,
} from "../controllers/school-auth.controller.js";
import {
  changeTeacherPasswordHandler,
  getCurrentTeacher,
  teacherLogin,
} from "../controllers/teacher-auth.controller.js";
import {
  requireAdmin,
  requireHeadOffice,
  requireSchool,
  requireTeacher,
} from "../middleware/authenticate.js";
import {
  forgotPasswordRateLimit,
  googleLoginRateLimit,
  loginRateLimit,
  schoolLoginRateLimit,
  teacherLoginRateLimit,
} from "../middleware/rate-limit.js";
import { validate } from "../middleware/validate.js";
import {
  changePasswordSchema,
  forgotPasswordRequestSchema,
  forgotPasswordVerifySchema,
  googleLoginSchema,
  loginSchema,
  schoolLoginSchema,
} from "../schemas/auth.schema.js";

export const authRouter = Router();

authRouter.post("/login", validate(loginSchema), loginRateLimit, login);
authRouter.post(
  "/google",
  validate(googleLoginSchema),
  googleLoginRateLimit,
  googleLogin,
);
authRouter.get("/me", requireAdmin, getCurrentAdmin);

authRouter.post(
  "/school/login",
  validate(schoolLoginSchema),
  schoolLoginRateLimit,
  schoolLogin,
);
authRouter.get("/school/me", requireSchool, getCurrentSchool);
authRouter.post(
  "/school/change-password",
  requireSchool,
  validate(changePasswordSchema),
  changeSchoolPasswordHandler,
);

authRouter.post(
  "/teacher/login",
  validate(schoolLoginSchema),
  teacherLoginRateLimit,
  teacherLogin,
);
authRouter.get("/teacher/me", requireTeacher, getCurrentTeacher);
authRouter.post(
  "/teacher/change-password",
  requireTeacher,
  validate(changePasswordSchema),
  changeTeacherPasswordHandler,
);

authRouter.post(
  "/head-office/login",
  validate(schoolLoginSchema),
  schoolLoginRateLimit,
  headOfficeLogin,
);
authRouter.get("/head-office/me", requireHeadOffice, getCurrentHeadOffice);

authRouter.post(
  "/forgot-password",
  validate(forgotPasswordRequestSchema),
  forgotPasswordRateLimit,
  requestForgotPasswordOtp,
);
authRouter.post(
  "/forgot-password/verify",
  validate(forgotPasswordVerifySchema),
  forgotPasswordRateLimit,
  verifyForgotPasswordOtp,
);

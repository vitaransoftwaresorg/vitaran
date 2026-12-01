"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2, Mail, Pencil, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  resetHeadOfficeSchoolPasswordAction,
  sendHeadOfficeSchoolCredentialsAction,
  updateHeadOfficeSchoolLoginEmailAction,
} from "@/features/head-office-portal/actions";
import {
  resetHeadOfficePasswordAction,
  sendHeadOfficeCredentialsAction,
} from "@/features/head-offices/actions";
import {
  resetSchoolPasswordAction,
  sendSchoolCredentialsAction,
} from "@/features/schools/actions";
import { CopyButton } from "@/features/schools/copy-button";
import {
  resetAdminTeacherPasswordAction,
  resetSchoolTeacherPasswordAction,
  sendAdminTeacherCredentialsAction,
  sendSchoolTeacherCredentialsAction,
} from "@/features/teachers/actions";

type MailResult = { ok: true; to: string } | { ok: false; message: string };
type EmailResult = { ok: true; accountEmail: string } | { ok: false; message: string };

type CredentialTarget =
  | { kind: "school"; id: string }
  | { kind: "head-office"; id: string }
  | { kind: "head-office-school"; id: string }
  | { kind: "admin-teacher"; id: string }
  | { kind: "school-teacher"; id: string };

type CredentialMailBarProps = {
  loginEmail: string;
  loginPhone?: string | null;
  password: string | null;
  setPasswordHref?: string;
  onSetPassword?: () => void;
  /** Who receives the mail (shown in copy). */
  recipientLabel: string;
  target: CredentialTarget;
};

function suggestPassword() {
  const chunk = Math.random().toString(36).slice(2, 6);
  const digits = String(Math.floor(1000 + Math.random() * 9000));
  return `${chunk}${digits}`;
}

async function sendCredentials(target: CredentialTarget): Promise<MailResult> {
  if (target.kind === "school") return sendSchoolCredentialsAction(target.id);
  if (target.kind === "head-office") return sendHeadOfficeCredentialsAction(target.id);
  if (target.kind === "head-office-school") {
    return sendHeadOfficeSchoolCredentialsAction(target.id);
  }
  if (target.kind === "admin-teacher") return sendAdminTeacherCredentialsAction(target.id);
  return sendSchoolTeacherCredentialsAction(target.id);
}

async function resetPassword(target: CredentialTarget, password: string): Promise<MailResult> {
  if (target.kind === "school") return resetSchoolPasswordAction(target.id, password);
  if (target.kind === "head-office") return resetHeadOfficePasswordAction(target.id, password);
  if (target.kind === "head-office-school") {
    return resetHeadOfficeSchoolPasswordAction(target.id, password);
  }
  if (target.kind === "admin-teacher") return resetAdminTeacherPasswordAction(target.id, password);
  return resetSchoolTeacherPasswordAction(target.id, password);
}

async function updateLoginEmail(
  target: CredentialTarget,
  accountEmail: string,
): Promise<EmailResult> {
  if (target.kind === "head-office-school") {
    return updateHeadOfficeSchoolLoginEmailAction(target.id, accountEmail);
  }
  return { ok: false, message: "Updating login email is not available here." };
}

/** Footer with visible credentials plus Send / Reset password actions. */
export function CredentialMailBar({
  loginEmail,
  loginPhone,
  password,
  setPasswordHref,
  onSetPassword,
  recipientLabel,
  target,
}: CredentialMailBarProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [resetOpen, setResetOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [newEmail, setNewEmail] = useState(loginEmail);
  const canEditEmail = target.kind === "head-office-school";

  const send = () =>
    startTransition(async () => {
      const result = await sendCredentials(target);
      if (result.ok) toast.success(`Credentials emailed to ${result.to}`);
      else toast.error(result.message);
    });

  const openReset = () => {
    setNewPassword("");
    setResetOpen(true);
  };

  const openEmail = () => {
    setNewEmail(loginEmail);
    setEmailOpen(true);
  };

  const confirmReset = () => {
    const next = newPassword.trim();
    if (next.length < 4) {
      toast.error("Use at least 4 characters for the password.");
      return;
    }
    startTransition(async () => {
      const result = await resetPassword(target, next);
      if (result.ok) {
        toast.success(`New password emailed to ${result.to}`);
        setResetOpen(false);
        router.refresh();
      } else {
        toast.error(result.message);
      }
    });
  };

  const confirmEmail = () => {
    const next = newEmail.trim().toLowerCase();
    if (!next || !next.includes("@")) {
      toast.error("Enter a valid email address.");
      return;
    }
    if (next === loginEmail.trim().toLowerCase()) {
      setEmailOpen(false);
      return;
    }
    startTransition(async () => {
      const result = await updateLoginEmail(target, next);
      if (result.ok) {
        toast.success(`Login email updated to ${result.accountEmail}`);
        setEmailOpen(false);
        router.refresh();
      } else {
        toast.error(result.message);
      }
    });
  };

  return (
    <>
      <footer className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-white px-4 py-3 text-sm text-neutral-500 shadow-[0_4px_16px_-8px_rgb(25_28_95/0.18)] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            Login email: <span className="font-semibold text-neutral-950">{loginEmail || "—"}</span>
          </span>
          {loginPhone ? (
            <>
              <span aria-hidden>·</span>
              <span>
                Phone: <span className="font-semibold text-neutral-950">{loginPhone}</span>
              </span>
            </>
          ) : null}
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1">
            Password:
            {password ? (
              <>
                <span className="font-mono font-semibold text-neutral-950">{password}</span>
                <CopyButton value={password} label="Password" />
              </>
            ) : onSetPassword ? (
              <button
                type="button"
                onClick={onSetPassword}
                className="font-semibold text-neutral-950 underline underline-offset-4"
              >
                Set password
              </button>
            ) : setPasswordHref ? (
              <Link
                href={setPasswordHref}
                className="font-semibold text-neutral-950 underline underline-offset-4"
              >
                Set password
              </Link>
            ) : (
              <span className="font-semibold text-neutral-950">—</span>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEditEmail ? (
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={openEmail}>
              <Pencil />
              Change email
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending || !password || !loginEmail}
            onClick={send}
          >
            {pending ? <Loader2 className="animate-spin" /> : <Mail />}
            Send credentials
          </Button>
          <Button type="button" size="sm" disabled={pending || !loginEmail} onClick={openReset}>
            <KeyRound />
            Reset password
          </Button>
        </div>
      </footer>

      <AlertDialog open={resetOpen} onOpenChange={(open) => !pending && setResetOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset password</AlertDialogTitle>
            <AlertDialogDescription>
              Set a new password for this {recipientLabel}. We&apos;ll email it to{" "}
              <span className="font-medium text-foreground">{loginEmail}</span>.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <Field>
            <FieldLabel htmlFor="reset-password">New password</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="reset-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.currentTarget.value)}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                disabled={pending}
                onClick={() => setNewPassword(suggestPassword())}
                aria-label="Suggest password"
              >
                <RefreshCw />
              </Button>
            </div>
          </Field>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="button" disabled={pending} onClick={confirmReset}>
              {pending ? <Loader2 className="animate-spin" /> : <Mail />}
              Save &amp; email
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={emailOpen} onOpenChange={(open) => !pending && setEmailOpen(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change login email</AlertDialogTitle>
            <AlertDialogDescription>
              Update the portal login email for this {recipientLabel}. They will sign in with the
              new address.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <Field>
            <FieldLabel htmlFor="login-email">Login email</FieldLabel>
            <Input
              id="login-email"
              type="email"
              value={newEmail}
              onChange={(event) => setNewEmail(event.currentTarget.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="button" disabled={pending} onClick={confirmEmail}>
              {pending ? <Loader2 className="animate-spin" /> : <Pencil />}
              Save email
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

"use client";

import { useState, useTransition } from "react";
import { KeyRound, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { LoginDiagnoseAccount, LoginDiagnoseAccountType } from "@/types/login-diagnose";
import { diagnoseLoginAction, resetLoginSessionsAction } from "./actions";

const ACCOUNT_TYPES: { value: LoginDiagnoseAccountType; label: string; hint: string }[] = [
  { value: "school", label: "School", hint: "Email, phone, or school code" },
  { value: "teacher", label: "Teacher", hint: "Email or phone" },
  { value: "head_office", label: "Head office", hint: "Email, phone, or HO code" },
  { value: "admin_employee", label: "Admin employee", hint: "Email" },
];

export function LoginDiagnosePanel() {
  const [type, setType] = useState<LoginDiagnoseAccountType>("school");
  const [query, setQuery] = useState("");
  const [account, setAccount] = useState<LoginDiagnoseAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [resetting, startReset] = useTransition();

  const hint = ACCOUNT_TYPES.find((t) => t.value === type)?.hint ?? "Email or code";

  function lookup() {
    const trimmed = query.trim();
    if (!trimmed) {
      setError("Enter an email, code, or phone to look up.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await diagnoseLoginAction(type, trimmed);
      if (!result.ok) {
        setAccount(null);
        setError(result.message);
        return;
      }
      setAccount(result.account);
    });
  }

  function resetSessions() {
    if (!account?.canResetSessions) return;
    startReset(async () => {
      const result = await resetLoginSessionsAction(account.type, account.id);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      setAccount({ ...account, note: result.message });
    });
  }

  return (
    <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-[0_4px_16px_-8px_rgb(25_28_95/0.12)]">
      <div className="mb-4">
        <h2 className="text-sm font-bold text-brand-950">Login diagnose</h2>
        <p className="mt-1 text-sm text-neutral-600">
          When a user is stuck logged in or their session will not clear, look them up and reset
          sessions. Their password stays the same; they sign in again on every device.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-[11rem_minmax(0,1fr)_auto]">
        <Field>
          <FieldLabel>Account type</FieldLabel>
          <Select
            value={type}
            onValueChange={(value) => {
              setType(value as LoginDiagnoseAccountType);
              setAccount(null);
              setError(null);
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ACCOUNT_TYPES.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <Field>
          <FieldLabel>Search</FieldLabel>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={hint}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                lookup();
              }
            }}
          />
        </Field>

        <div className="flex items-end">
          <Button type="button" disabled={pending} onClick={lookup} className="gap-1.5 w-full sm:w-auto">
            {pending ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
            Look up
          </Button>
        </div>
      </div>

      {error ? <FieldError className="mt-3">{error}</FieldError> : null}

      {account ? (
        <div className="mt-5 rounded-lg border border-brand-100 bg-brand-50/40 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-semibold text-brand-950">{account.name}</p>
              <p className="text-xs text-neutral-600">
                {[
                  account.code ? `Code ${account.code}` : null,
                  account.email,
                  account.phone,
                  `Status ${account.status}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="text-xs text-neutral-500 pt-1">{account.note}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={!account.canResetSessions || resetting}
              onClick={resetSessions}
              className="gap-1.5"
            >
              {resetting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <KeyRound className="size-4" />
              )}
              Reset sessions
            </Button>
          </div>
          {!account.canResetSessions ? (
            <p className="mt-3 text-xs text-amber-800">
              {account.hasPassword
                ? "Sessions cannot be reset for this account in its current state."
                : "This account has no recoverable password. Set a password first, then reset sessions."}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { deleteStudentResultAction } from "./actions";

type DeleteStudentResultButtonProps = {
  resultSetId: string;
  classLevel: number;
  roll: string;
  name: string;
  /** 0-based index among name-saved rows that share the same name (blank registrations). */
  matchIndex?: number;
  /** Where to go when this was the class's last saved result and the sheet is removed. */
  backHref: string;
};

/** Admin: remove one student's result — their report card and saved OMR go with it. */
export function DeleteStudentResultButton({
  resultSetId,
  classLevel,
  roll,
  name,
  matchIndex = 0,
  backHref,
}: DeleteStudentResultButtonProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const label = name || roll || "this student";

  function confirm() {
    startTransition(async () => {
      const result = await deleteStudentResultAction(resultSetId, classLevel, {
        roll,
        name,
        matchIndex,
      });
      if (!result.ok) {
        toast.error(result.message);
        setOpen(false);
        router.refresh();
        return;
      }
      toast.success(`Result deleted for ${label}`);
      setOpen(false);
      if (result.sheetRemoved) router.push(backHref);
      router.refresh();
    });
  }

  return (
    <>
      <button
        type="button"
        title="Delete result"
        aria-label={`Delete result of ${label}`}
        onClick={() => setOpen(true)}
        className="inline-flex size-8 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-destructive/10 hover:text-destructive [&_svg]:size-4"
      >
        <Trash2 />
      </button>
      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-destructive/10 text-destructive">
              <Trash2 />
            </AlertDialogMedia>
            <AlertDialogTitle>Delete this student&apos;s result?</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="font-medium text-foreground">
                {name}
                {roll ? ` · ${roll}` : ""}
              </span>{" "}
              — marks, report card and saved OMR for this test will be removed, and class ranks
              recalculated. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending} onClick={confirm}>
              {pending && <Loader2 className="animate-spin" />}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

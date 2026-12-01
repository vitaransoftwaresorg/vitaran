"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2 } from "lucide-react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Student } from "@/types/student";
import { assignWalkInResultAction } from "./actions";

type AssignWalkInRollProps = {
  resultSetId: string;
  classLevel: number;
  sourceRoll: string;
  sourceName: string;
  sourceMatchIndex: number;
  /** Roster students in this class whose marks for this test are empty. */
  emptyTargets: Student[];
};

export function AssignWalkInRollButton({
  resultSetId,
  classLevel,
  sourceRoll,
  sourceName,
  sourceMatchIndex,
  emptyTargets,
}: AssignWalkInRollProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [targetRoll, setTargetRoll] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const items = useMemo(
    () =>
      emptyTargets.map((student) => ({
        value: student.rollNo,
        label: `${student.rollNo} · ${student.name}`,
      })),
    [emptyTargets],
  );

  function confirm() {
    if (!targetRoll) {
      toast.error("Pick a registration number with empty marks.");
      return;
    }
    startTransition(async () => {
      const result = await assignWalkInResultAction(resultSetId, classLevel, {
        sourceRoll,
        sourceName,
        sourceMatchIndex,
        targetRoll,
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(`Assigned to ${result.targetRoll} · ${result.targetName}`);
      setOpen(false);
      setTargetRoll(null);
      router.refresh();
    });
  }

  if (emptyTargets.length === 0) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8 gap-1.5"
        disabled
        title="No empty registration numbers in this class"
      >
        <Link2 className="size-3.5" />
        Assign
      </Button>
    );
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8 gap-1.5"
        onClick={() => {
          setTargetRoll(null);
          setOpen(true);
        }}
      >
        <Link2 className="size-3.5" />
        Assign
      </Button>

      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Assign registration number</AlertDialogTitle>
            <AlertDialogDescription>
              Move marks for{" "}
              <span className="font-medium text-foreground">{sourceName || "this name-saved row"}</span>
              {sourceRoll ? (
                <>
                  {" "}
                  (roll <span className="font-mono">{sourceRoll}</span>)
                </>
              ) : null}{" "}
              onto a registration that has no marks for this test. The name-saved row is removed.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <Field>
            <FieldLabel>Registration number</FieldLabel>
            <Select
              items={items}
              value={targetRoll}
              onValueChange={(value) => setTargetRoll(value)}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select empty registration" />
              </SelectTrigger>
              <SelectContent>
                {items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="button" disabled={pending || !targetRoll} onClick={confirm} className="gap-1.5">
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              Assign
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

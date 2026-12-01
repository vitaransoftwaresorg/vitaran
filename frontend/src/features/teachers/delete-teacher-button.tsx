"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { deleteSchoolTeacherAction } from "./actions";

type DeleteTeacherButtonProps = {
  teacherId: string;
  teacherName: string;
  /** Where to go after a successful delete. */
  afterHref?: string;
  className?: string;
};

export function DeleteTeacherButton({
  teacherId,
  teacherName,
  afterHref = "/school/teachers",
  className,
}: DeleteTeacherButtonProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <button
      type="button"
      disabled={pending}
      className={cn(
        buttonVariants({ size: "sm" }),
        "border border-red-300/40 bg-red-500/15 text-white hover:bg-red-500/25",
        className,
      )}
      onClick={() => {
        if (!window.confirm(`Delete ${teacherName}?`)) return;
        startTransition(async () => {
          const result = await deleteSchoolTeacherAction(teacherId);
          if (!result.ok) {
            toast.error(result.message ?? "Could not delete teacher");
            return;
          }
          toast.success(`${teacherName} was deleted`);
          router.push(afterHref);
          router.refresh();
        });
      }}
    >
      {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
      Delete
    </button>
  );
}

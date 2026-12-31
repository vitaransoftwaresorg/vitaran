"use client";

import { useRef, useState, useTransition } from "react";
import { Download, FileText, Loader2, Trash2, Upload } from "lucide-react";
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
import { TableSearch, matchesSearch } from "@/components/shared/table-search";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDateTime } from "@/utils/format";
import type { ScanInboxFile } from "@/services/scans-inbox";
import {
  deleteAllScanInboxFilesAction,
  deleteScanInboxFileAction,
  uploadScanInboxFileAction,
} from "./actions";

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export function ScansInboxBoard({ initialFiles }: { initialFiles: ScanInboxFile[] }) {
  const [files, setFiles] = useState(initialFiles);
  const [query, setQuery] = useState("");
  const [uploading, setUploading] = useState(false);
  const [deletingName, setDeletingName] = useState<string | null>(null);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  const visible = files.filter((file) => matchesSearch(query, file.name));

  function handleUpload(file: File) {
    setUploading(true);
    startTransition(async () => {
      const form = new FormData();
      form.append("file", file);
      const result = await uploadScanInboxFileAction(form);
      setUploading(false);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setFiles((prev) => [result.file, ...prev.filter((row) => row.name !== result.file.name)]);
      toast.success("File uploaded");
    });
  }

  function handleDelete(name: string) {
    setDeletingName(name);
    startTransition(async () => {
      const result = await deleteScanInboxFileAction(name);
      setDeletingName(null);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setFiles((prev) => prev.filter((row) => row.name !== name));
      toast.success("File deleted");
    });
  }

  function handleDeleteAll() {
    startTransition(async () => {
      const result = await deleteAllScanInboxFilesAction();
      setConfirmDeleteAll(false);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      setFiles([]);
      toast.success(result.deleted > 0 ? `Deleted ${result.deleted} file(s)` : "Nothing to delete");
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <TableSearch value={query} onChange={setQuery} placeholder="Search files" />
        <div className="flex shrink-0 flex-wrap gap-2">
          <input
            ref={inputRef}
            type="file"
            className="sr-only"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0] ?? null;
              event.currentTarget.value = "";
              if (file) handleUpload(file);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
            {uploading ? "Uploading…" : "Upload"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 text-red-600 hover:text-red-700"
            disabled={files.length === 0 || pending}
            onClick={() => setConfirmDeleteAll(true)}
          >
            <Trash2 className="size-3.5" />
            Delete all
          </Button>
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 px-6 py-12 text-center text-sm text-neutral-500">
          {files.length === 0
            ? "No scanned files yet — they will appear here as soon as the Xerox shop uploads them, or upload one yourself."
            : "No files match your search."}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-neutral-200">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead className="w-28">Size</TableHead>
                <TableHead className="w-48">Received</TableHead>
                <TableHead className="w-24 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((file) => (
                <TableRow key={file.name}>
                  <TableCell className="max-w-0">
                    <a
                      href={`/admin/scanned-files/${encodeURIComponent(file.name)}/file`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-2 truncate font-medium text-brand-700 hover:underline"
                      title={file.name}
                    >
                      <FileText className="size-4 shrink-0 text-neutral-400" />
                      <span className="truncate">{file.name}</span>
                    </a>
                  </TableCell>
                  <TableCell className="text-neutral-600 tabular-nums">{formatBytes(file.size)}</TableCell>
                  <TableCell className="text-neutral-600">{formatDateTime(file.modifiedAt)}</TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        render={
                          <a
                            href={`/admin/scanned-files/${encodeURIComponent(file.name)}/file?download=1`}
                          />
                        }
                      >
                        <Download className="size-4" />
                        <span className="sr-only">Download</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-red-600 hover:text-red-700"
                        disabled={deletingName === file.name}
                        onClick={() => handleDelete(file.name)}
                      >
                        {deletingName === file.name ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Trash2 className="size-4" />
                        )}
                        <span className="sr-only">Delete</span>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <AlertDialog open={confirmDeleteAll} onOpenChange={(open) => !pending && setConfirmDeleteAll(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete all scanned files?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes all {files.length} file(s) in the incoming folder. This cannot be
              undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={handleDeleteAll}
              className="gap-1.5"
            >
              {pending ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              Delete all
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

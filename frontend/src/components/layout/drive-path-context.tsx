"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import {
  isAnswerKeyEditorPath,
  isAnswerKeysEditorPath,
  isSchoolKeysEditorPath,
  readAnswerKeysFolderCrumbs,
  readSchoolKeysFolderCrumbs,
  writeAnswerKeysFolderTrail,
  writeSchoolKeysFolderTrail,
} from "@/features/answer-keys/drive-path";
import {
  isResultDetailPath,
  readResultsFolderCrumbs,
} from "@/features/results/portal-drive-path";

export type DrivePathCrumb = { label: string; href: string };

type DrivePathContextValue = {
  crumbs: DrivePathCrumb[];
  setCrumbs: (crumbs: DrivePathCrumb[]) => void;
};

const DrivePathContext = createContext<DrivePathContextValue | null>(null);

function sameCrumbs(a: DrivePathCrumb[], b: DrivePathCrumb[]) {
  return (
    a.length === b.length &&
    a.every((crumb, index) => crumb.href === b[index]?.href && crumb.label === b[index]?.label)
  );
}

type KeyNavSection = "answer-keys" | "school-keys" | "other";

function keyNavSection(pathname: string): KeyNavSection {
  if (pathname.includes("/school-keys")) return "school-keys";
  if (pathname.includes("/answer-keys")) return "answer-keys";
  return "other";
}

/** Lets folder drives push path into the top navbar instead of a second crumb row. */
export function DrivePathProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [crumbs, setCrumbsState] = useState<DrivePathCrumb[]>([]);
  const previousSection = useRef<KeyNavSection>(keyNavSection(pathname));

  const setCrumbs = useCallback(
    (next: DrivePathCrumb[]) => {
      const section = keyNavSection(pathname);
      // Drop crumbs from the other keys section so the top trail never mixes.
      const scoped =
        section === "school-keys"
          ? next.filter((crumb) => crumb.href.includes("/school-keys"))
          : section === "answer-keys"
            ? next.filter(
                (crumb) =>
                  crumb.href.includes("/answer-keys") && !crumb.href.includes("/school-keys"),
              )
            : next;
      setCrumbsState((current) => (sameCrumbs(current, scoped) ? current : scoped));
      // Persist while browsing answer-key / school-key folders so the editor can return there.
      if (isAnswerKeyEditorPath(pathname)) return;
      const href =
        typeof window !== "undefined"
          ? `${window.location.pathname}${window.location.search}`
          : pathname;
      if (section === "school-keys") {
        writeSchoolKeysFolderTrail(href, scoped);
        return;
      }
      if (section === "answer-keys") {
        writeAnswerKeysFolderTrail(href, scoped);
      }
    },
    [pathname],
  );

  useEffect(() => {
    const section = keyNavSection(pathname);
    // Switching Answer Keys ↔ School Keys must not keep the other section's trail.
    if (
      previousSection.current !== section &&
      (previousSection.current === "answer-keys" ||
        previousSection.current === "school-keys" ||
        section === "answer-keys" ||
        section === "school-keys")
    ) {
      setCrumbsState([]);
    }
    previousSection.current = section;

    if (isSchoolKeysEditorPath(pathname)) {
      setCrumbsState(readSchoolKeysFolderCrumbs());
      return;
    }
    if (isAnswerKeysEditorPath(pathname)) {
      // Keep folder trail when opening Enter answers / Edit — don't wipe to "Answers".
      setCrumbsState(readAnswerKeysFolderCrumbs());
      return;
    }
    if (isResultDetailPath(pathname)) {
      // Keep Test folder when opening a class sheet — Back returns to the class list.
      const stored = readResultsFolderCrumbs();
      if (stored.length > 0) setCrumbsState(stored);
      return;
    }
    // Paths that push their own trail (SchoolNavTrail / ProgramNavTrail / drives).
    // Keep their crumbs across Suspense remounts; clear only when leaving those areas.
    if (
      pathname.includes("/answer-keys") ||
      pathname.includes("/school-keys") ||
      pathname.includes("/results") ||
      pathname.includes("/subject-reports") ||
      pathname.includes("/students") ||
      pathname.includes("/teachers") ||
      pathname.includes("/schools/") ||
      pathname.includes("/head-offices/") ||
      /\/programs\/[^/]+/.test(pathname)
    ) {
      return;
    }
    setCrumbsState([]);
  }, [pathname]);

  const value = useMemo(() => ({ crumbs, setCrumbs }), [crumbs, setCrumbs]);

  return <DrivePathContext.Provider value={value}>{children}</DrivePathContext.Provider>;
}

export function useDrivePathCrumbs() {
  return useContext(DrivePathContext)?.crumbs ?? [];
}

export function useSetDrivePathCrumbs() {
  return useContext(DrivePathContext)?.setCrumbs;
}

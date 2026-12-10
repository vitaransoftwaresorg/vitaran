"use client";

import { useMemo, useSyncExternalStore } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useDrivePathCrumbs } from "@/components/layout/drive-path-context";
import {
  officeIdFromAdminPath,
  schoolIdFromAdminPath,
  useAdminNavLabel,
} from "@/features/admin/nav-labels";
import {
  isAnswerKeyEditorPath,
  readAnswerKeysReturnHref,
  readSchoolKeysReturnHref,
} from "@/features/answer-keys/drive-path";
import { readResultsReturnHref } from "@/features/results/portal-drive-path";

/** false during SSR + hydration; true after mount so sessionStorage reads can't mismatch HTML. */
function useHasClientStore() {
  return useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
}

export type PortalNavCrumb = { label: string; href: string };

function isResultsEnterPath(pathname: string) {
  return pathname === "/admin/results/enter";
}

function isResultsFolderPath(pathname: string) {
  return /\/results$/.test(pathname);
}

function isSectionRootLabel(label: string) {
  const value = label.trim().toLowerCase();
  return (
    value === "results" ||
    value === "results and ranks" ||
    value === "answer keys" ||
    value === "school keys" ||
    value === "key objections" ||
    value === "teachers" ||
    value === "programs" ||
    value === "schools" ||
    value === "head offices" ||
    value === "students" ||
    value === "subject reports" ||
    value === "resources" ||
    value === "teacher resources" ||
    value === "omr scan" ||
    value === "classes"
  );
}

function isClassLeafLabel(label: string) {
  return /^class\s+\d+/i.test(label.trim());
}

function dedupeCrumbs(crumbs: PortalNavCrumb[]) {
  const out: PortalNavCrumb[] = [];
  for (const crumb of crumbs) {
    const prev = out[out.length - 1];
    if (prev && prev.href === crumb.href && prev.label === crumb.label) continue;
    // Drop a repeated school/test block if the section root leaked back in.
    if (
      isSectionRootLabel(crumb.label) &&
      out.some((row) => /\/results$|\/answer-keys$|\/school-keys$/.test(row.href))
    ) {
      continue;
    }
    out.push(crumb);
  }
  return out;
}

function isHomeCrumb(crumb: PortalNavCrumb) {
  return (
    crumb.label === "Dashboard" ||
    crumb.label === "Office Dashboard" ||
    crumb.href === "/admin" ||
    crumb.href === "/school" ||
    crumb.href === "/teacher" ||
    crumb.href === "/head-office"
  );
}

/** True on the portal home (or empty trail) — hide the breadcrumb bar. */
export function isHomeOnlyTrail(crumbs: PortalNavCrumb[]) {
  if (crumbs.length === 0) return true;
  if (crumbs.length > 1) return false;
  return isHomeCrumb(crumbs[0]!);
}

/** Dashboard is in the sidebar — omit it from the trail except on the home page itself. */
function withoutHomeCrumb(crumbs: PortalNavCrumb[]) {
  if (crumbs.length <= 1) return crumbs;
  const home = crumbs[0];
  if (!home || !isHomeCrumb(home)) return crumbs;
  return crumbs.slice(1);
}

function sectionThrough(
  routeCrumbs: PortalNavCrumb[],
  match: (href: string) => boolean,
): PortalNavCrumb[] {
  const index = routeCrumbs.findIndex((crumb) => match(crumb.href));
  return index >= 0 ? routeCrumbs.slice(0, index + 1) : routeCrumbs.slice(0, 2);
}

/**
 * One continuous top-navbar trail: route section + drive folders.
 * Folder lists never keep a Class leaf; enter pages never repeat "Results".
 */
export function usePortalNavCrumbs(routeCrumbs: PortalNavCrumb[]): PortalNavCrumb[] {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const driveCrumbs = useDrivePathCrumbs();
  const hasClientStore = useHasClientStore();
  const isSchoolKeysArea = pathname.includes("/school-keys");
  const isAnswerKeysArea = pathname.includes("/answer-keys");
  const answerKeysReturnHref = hasClientStore && isAnswerKeysArea ? readAnswerKeysReturnHref() : null;
  const schoolKeysReturnHref = hasClientStore && isSchoolKeysArea ? readSchoolKeysReturnHref() : null;
  const resultsReturnHref = hasClientStore ? readResultsReturnHref() : null;
  // School Keys editor keeps school id in ?from=, not in the answers path.
  const schoolIdFromReturn =
    schoolKeysReturnHref && isSchoolKeysArea
      ? new URLSearchParams(schoolKeysReturnHref.split("?")[1] ?? "").get("school")
      : null;
  const schoolId =
    schoolIdFromAdminPath(pathname) ?? schoolIdFromReturn ?? searchParams.get("school");
  const officeIdFromQuery =
    searchParams.get("from") === "head-office" ? searchParams.get("office") : null;
  const officeId = officeIdFromAdminPath(pathname) ?? officeIdFromQuery;
  // Must use getServerSnapshot=null so SSR HTML matches the first client paint.
  const schoolName = useAdminNavLabel("school", schoolId);
  const officeName = useAdminNavLabel("office", officeId);

  return useMemo(() => {
    // Never mix Answer Keys folder crumbs into School Keys (or the reverse).
    const folders = driveCrumbs.filter((crumb) => {
      if (isSectionRootLabel(crumb.label)) return false;
      const href = crumb.href;
      if (isSchoolKeysArea) return href.includes("/school-keys");
      if (isAnswerKeysArea) {
        return href.includes("/answer-keys") && !href.includes("/school-keys");
      }
      return true;
    });
    const finish = (crumbs: PortalNavCrumb[]) => withoutHomeCrumb(dedupeCrumbs(crumbs));

    if (isAnswerKeyEditorPath(pathname)) {
      const isSchoolKey = pathname.includes("/school-keys/");
      const sectionRe = isSchoolKey ? /\/school-keys$/ : /\/answer-keys$/;
      const returnHref = isSchoolKey ? schoolKeysReturnHref : answerKeysReturnHref;
      const section = sectionThrough(routeCrumbs, (href) => sectionRe.test(href));
      const withFolderHome = section.map((crumb) =>
        sectionRe.test(crumb.href) && returnHref ? { ...crumb, href: returnHref } : crumb,
      );
      // Rebuild School → Program → Test from ?from= when session crumbs were not written yet.
      let trail = folders;
      if (trail.length === 0 && returnHref) {
        const base = returnHref.split("?")[0] ?? "";
        const params = new URLSearchParams(returnHref.split("?")[1] ?? "");
        const schoolParam = params.get("school");
        const programParam = params.get("program");
        const testParam = params.get("test");
        if (isSchoolKey && schoolParam) {
          const schoolOnly = `${base}?school=${encodeURIComponent(schoolParam)}`;
          trail = [{ label: schoolName ?? "School", href: schoolOnly }];
          if (programParam) {
            const programOnly = `${schoolOnly}&program=${encodeURIComponent(programParam)}`;
            trail.push({ label: programParam, href: programOnly });
            if (testParam) {
              const testOnly = `${programOnly}&test=${encodeURIComponent(testParam)}`;
              trail.push({ label: `Test ${testParam}`, href: testOnly });
            }
          } else if (testParam) {
            trail.push({ label: `Test ${testParam}`, href: returnHref });
          }
        } else if (testParam) {
          trail = [{ label: `Test ${testParam}`, href: returnHref }];
        }
      }
      const leafLabel = pathname.endsWith("/edit") ? "Edit" : "Enter answers";
      return finish([...withFolderHome, ...trail, { label: leafLabel, href: pathname }]);
    }

    // School Keys folders: School → Program → Test (from drive crumbs or URL).
    if (pathname === "/admin/school-keys") {
      const section = sectionThrough(routeCrumbs, (href) => /\/school-keys$/.test(href));
      const school = searchParams.get("school");
      const program = searchParams.get("program");
      const test = searchParams.get("test");
      let trail = folders.filter((crumb) => {
        if (!school) return false;
        // Class leaf only belongs on the answers editor, not the folder list.
        if (isClassLeafLabel(crumb.label)) return false;
        if (!test && /test\s+\d+/i.test(crumb.label)) return false;
        return true;
      });
      // Rebuild when drive crumbs were cleared / not written yet — keep School Keys trail intact.
      if (school && trail.length === 0) {
        const schoolOnly = `${pathname}?school=${encodeURIComponent(school)}`;
        trail = [{ label: schoolName ?? "School", href: schoolOnly }];
        if (program) {
          const programOnly = `${schoolOnly}&program=${encodeURIComponent(program)}`;
          trail.push({ label: program, href: programOnly });
          if (test) {
            trail.push({
              label: `Test ${test}`,
              href: `${programOnly}&test=${encodeURIComponent(test)}`,
            });
          }
        }
      }
      return finish([...section, ...(school ? trail : [])]);
    }

    // Answer Keys folders: Type / School → Program → Test (never mix School Keys crumbs).
    if (
      pathname === "/admin/answer-keys" ||
      pathname === "/school/answer-keys" ||
      pathname === "/teacher/answer-keys"
    ) {
      const section = sectionThrough(routeCrumbs, (href) => /\/answer-keys$/.test(href));
      const type = searchParams.get("type");
      const program = searchParams.get("program");
      const school = searchParams.get("school");
      const test = searchParams.get("test");
      let trail = folders.filter((crumb) => {
        if (!program && !school && !test && !type) return false;
        if (isClassLeafLabel(crumb.label)) return false;
        if (!test && /test\s+\d+/i.test(crumb.label)) return false;
        return true;
      });
      // Rebuild from the URL when drive crumbs are empty so the top trail never disappears.
      if (trail.length === 0 && (program || school || test || type)) {
        const params = new URLSearchParams();
        if (type) params.set("type", type);
        if (school) {
          params.set("school", school);
          trail.push({
            label: schoolName ?? "School",
            href: `${pathname}?${params}`,
          });
        } else if (type) {
          trail.push({
            label: type === "CUSTOMIZED" ? "Customized" : "Regular",
            href: `${pathname}?${params}`,
          });
        }
        if (program) {
          params.set("program", program);
          trail.push({ label: program, href: `${pathname}?${params}` });
        }
        if (test) {
          params.set("test", test);
          trail.push({ label: `Test ${test}`, href: `${pathname}?${params}` });
        }
      }
      return finish([...section, ...(program || school || test || type ? trail : [])]);
    }

    if (isResultsEnterPath(pathname)) {
      const section = sectionThrough(routeCrumbs, (href) => /\/results$/.test(href));
      return finish([...section, ...folders]);
    }

    // Results folder list: School → Test only. Class rows are list items, not nav.
    if (isResultsFolderPath(pathname)) {
      const section = sectionThrough(routeCrumbs, (href) => /\/results$/.test(href));
      const listFolders = folders.filter((crumb) => !isClassLeafLabel(crumb.label));
      // If query has no test yet, keep only school (drop stale test crumbs).
      const test = searchParams.get("test");
      const school = searchParams.get("school");
      const scoped = listFolders.filter((crumb) => {
        if (!school && !test) return false;
        if (!test && /test\s+\d+/i.test(crumb.label)) return false;
        return true;
      });
      return finish([...section, ...(school || test ? scoped : [])]);
    }

    // Result detail: Results → Test → Class (Test links back to the class list).
    if (/\/results\/[^/]+$/.test(pathname)) {
      const section = sectionThrough(routeCrumbs, (href) => /\/results$/.test(href));
      const rest = routeCrumbs
        .slice(section.length)
        .filter((crumb) => crumb.label !== "Details" && crumb.label !== "Result");
      const trail =
        folders.length > 0
          ? folders
          : resultsReturnHref
            ? [
                {
                  label: (() => {
                    const test = new URLSearchParams(resultsReturnHref.split("?")[1] ?? "").get("test");
                    return test ? `Test ${test}` : "Test";
                  })(),
                  href: resultsReturnHref,
                },
                ...rest,
              ]
            : rest;
      return finish([...section, ...trail]);
    }

    // Students drive — always rooted at Students (never jumps into Schools).
    // Profile pages keep School → Class → Section from drive crumbs (no UUID leaf).
    if (pathname === "/admin/schools/students" || pathname.startsWith("/admin/schools/students/")) {
      const school = searchParams.get("school");
      if (!school && pathname === "/admin/schools/students") {
        return finish([{ label: "Students", href: "/admin/schools/students" }]);
      }
      const onProfile = pathname !== "/admin/schools/students";
      const rest = onProfile
        ? []
        : routeCrumbs
            .slice(2)
            .filter((crumb) => crumb.label !== "Students" && crumb.label !== "Details");
      return finish([
        { label: "Students", href: "/admin/schools/students" },
        ...folders,
        ...rest,
      ]);
    }

    // School / teacher Students: keep Class → Section on profile pages.
    if (
      pathname === "/school/students" ||
      pathname.startsWith("/school/students/") ||
      pathname === "/teacher/students" ||
      pathname.startsWith("/teacher/students/")
    ) {
      const section = sectionThrough(routeCrumbs, (href) => /\/students$/.test(href));
      const onProfile = !/\/students$/.test(pathname);
      const rest = onProfile
        ? []
        : routeCrumbs
            .slice(section.length)
            .filter((crumb) => crumb.label !== "Details" && crumb.label !== "Students");
      return finish([...section, ...folders, ...rest]);
    }

    // Subject Reports: Subject Reports → School → Class (class is the open report).
    if (
      pathname === "/admin/subject-reports" ||
      pathname === "/school/subject-reports" ||
      pathname === "/teacher/subject-reports"
    ) {
      const section = sectionThrough(routeCrumbs, (href) => /\/subject-reports$/.test(href));
      const school = searchParams.get("school");
      const classParam = searchParams.get("class");
      if (!school && !classParam && pathname === "/admin/subject-reports") {
        return finish([{ label: "Subject Reports", href: pathname }]);
      }
      if (!classParam && (pathname === "/school/subject-reports" || pathname === "/teacher/subject-reports")) {
        return finish([{ label: "Subject Reports", href: pathname }]);
      }
      return finish([...section, ...folders]);
    }

    // Teachers drive: from Teachers page vs from school profile (?from=school).
    if (/\/teachers$/.test(pathname)) {
      const school = searchParams.get("school") ?? searchParams.get("schoolId");
      const fromSchool = searchParams.get("from") === "school";
      if (!school) {
        return finish([{ label: "Schools", href: "/admin/teachers" }]);
      }
      return finish([
        { label: "Schools", href: fromSchool ? "/admin/schools" : "/admin/teachers" },
        ...folders,
      ]);
    }

    // Program detail / edit: Dashboard › Programs › Name [› Edit]
    if (/\/programs\/[^/]+(\/edit)?$/.test(pathname) && !pathname.endsWith("/programs/new")) {
      const section = sectionThrough(routeCrumbs, (href) => /\/programs$/.test(href));
      return finish([...section, ...folders]);
    }

    // Head office: Dashboard › Head Offices › Name profile [› Edit]
    if (
      /\/head-offices\/[^/]+/.test(pathname) &&
      !pathname.endsWith("/head-offices/new")
    ) {
      const section = sectionThrough(routeCrumbs, (href) => /\/head-offices$/.test(href));
      const rest = routeCrumbs.slice(section.length).filter(
        (crumb) =>
          crumb.label !== "Details" &&
          crumb.label !== "Office" &&
          crumb.label !== "Edit" &&
          crumb.label !== "Profile",
      );
      const officeHref = officeId ? `/admin/head-offices/${officeId}` : null;
      const profileLabel = officeName
        ? officeName
            .trim()
            .split(/\s+/)
            .concat("profile")
            .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word))
            .join(" ")
        : null;
      const named =
        profileLabel &&
        officeHref &&
        !folders.some((crumb) => crumb.href === officeHref)
          ? [{ label: profileLabel, href: officeHref }, ...folders]
          : folders;
      return finish([...section, ...named, ...rest]);
    }

    // School detail / edit: Dashboard › Schools › Name [› Edit]
    // Nested school routes (programs, classes, …) keep school name before the leaf.
    // Skip the Students drive — handled above (URL is /admin/schools/students).
    // From a head office: still show Schools trail; Back uses ?from=head-office&office=.
    if (
      /\/schools\/[^/]+/.test(pathname) &&
      !pathname.endsWith("/schools/new") &&
      pathname !== "/admin/schools/students" &&
      !pathname.startsWith("/admin/schools/students/")
    ) {
      const fromHeadOffice = searchParams.get("from") === "head-office";
      const officeParam = searchParams.get("office");
      const schoolQuery =
        fromHeadOffice && officeParam
          ? `?from=head-office&office=${encodeURIComponent(officeParam)}`
          : "";
      const schoolHref = schoolId ? `/admin/schools/${schoolId}${schoolQuery}` : null;
      const named =
        schoolName && schoolHref && !folders.some((crumb) => crumb.href.split("?")[0] === `/admin/schools/${schoolId}`)
          ? [{ label: schoolName, href: schoolHref }, ...folders]
          : folders.map((crumb) =>
              crumb.href.startsWith("/admin/schools/") && schoolQuery && !crumb.href.includes("?")
                ? { ...crumb, href: `${crumb.href}${schoolQuery}` }
                : crumb,
            );

      const section = sectionThrough(routeCrumbs, (href) => /\/schools$/.test(href));
      const rest = routeCrumbs.slice(section.length).filter((crumb) => crumb.label !== "Details");
      return finish([...section, ...named, ...rest]);
    }

    return finish([...routeCrumbs, ...folders]);
  }, [
    routeCrumbs,
    driveCrumbs,
    pathname,
    searchParams,
    schoolId,
    schoolName,
    officeId,
    officeName,
    answerKeysReturnHref,
    schoolKeysReturnHref,
    resultsReturnHref,
  ]);
}

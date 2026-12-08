import {
  BookOpen,
  ClipboardList,
  KeyRound,
  LayoutDashboard,
  ScanLine,
  Trophy,
  Users,
  type LucideIcon,
} from "lucide-react";

export type TeacherNavItem = {
  title: string;
  href: string;
  icon: LucideIcon;
};

export type TeacherNavGroup = {
  label: string;
  items: TeacherNavItem[];
};

export const teacherNavGroups: TeacherNavGroup[] = [
  {
    label: "Overview",
    items: [{ title: "Dashboard", href: "/teacher", icon: LayoutDashboard }],
  },
  {
    label: "Teaching",
    items: [
      { title: "Students", href: "/teacher/students", icon: Users },
      { title: "Resources", href: "/teacher/resources", icon: BookOpen },
      { title: "Answer Keys", href: "/teacher/answer-keys", icon: KeyRound },
      { title: "Results and Ranks", href: "/teacher/results", icon: Trophy },
      { title: "Subject Reports", href: "/teacher/subject-reports", icon: ClipboardList },
      { title: "OMR Scan", href: "/teacher/omr-scan", icon: ScanLine },
    ],
  },
];

const allItems = teacherNavGroups.flatMap((group) => group.items);

export function isTeacherNavActive(href: string, pathname: string): boolean {
  if (pathname === href) return true;
  if (href === "/teacher") return false;

  const longerMatch = allItems.some(
    (item) =>
      item.href !== href &&
      item.href.startsWith(href) &&
      (pathname === item.href || pathname.startsWith(`${item.href}/`)),
  );

  return !longerMatch && pathname.startsWith(`${href}/`);
}

const SEGMENT_LABELS: Record<string, string> = {
  students: "Students",
  resources: "Resources",
  "answer-keys": "Answer Keys",
  answers: "Answer key",
  edit: "Edit",
  results: "Results and Ranks",
  "subject-reports": "Subject Reports",
  "omr-scan": "OMR Scan",
};

function crumbLabel(segment: string, previous: string | undefined) {
  if (SEGMENT_LABELS[segment]) return SEGMENT_LABELS[segment];
  if (previous === "answer-keys") return "Key";
  return "Details";
}

export type TeacherBreadcrumb = { label: string; href: string };

export function getTeacherBreadcrumbs(pathname: string): TeacherBreadcrumb[] {
  const segments = pathname.split("/").filter(Boolean).slice(1);
  const crumbs: TeacherBreadcrumb[] = [{ label: "Dashboard", href: "/teacher" }];

  segments.forEach((segment, index) => {
    crumbs.push({
      label: crumbLabel(segment, segments[index - 1]),
      href: `/teacher/${segments.slice(0, index + 1).join("/")}`,
    });
  });

  return crumbs;
}

/** Only the dashboard is a root — resources and other sections get Back → Dashboard. */
export function getTeacherParentHref(pathname: string, search = ""): string | null {
  const dashboard = "/teacher";
  if (pathname === dashboard) return null;
  if (pathname === "/teacher/subject-reports") {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    if (params.has("class")) return "/teacher/subject-reports";
    return dashboard;
  }
  if (allItems.some((item) => item.href === pathname)) return dashboard;
  // `/answer-keys/:id` redirects to `/answers`, so Back must skip that stub.
  if (/\/answer-keys\/[^/]+\/answers$/.test(pathname)) return pathname.replace(/\/[^/]+\/answers$/, "");
  // Class result sheet → that test’s class list (not the tests root).
  if (/\/results\/[^/]+$/.test(pathname)) {
    const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
    const from = params.get("from");
    if (from?.startsWith("/teacher/results")) return from;
    return "/teacher/results";
  }
  return getTeacherBreadcrumbs(pathname).at(-2)?.href ?? dashboard;
}

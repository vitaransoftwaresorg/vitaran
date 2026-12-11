import { PDFDocument, StandardFonts, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { displaySectionName } from "../utils/section-label.js";
import {
  BRAND_50,
  BRAND_200,
  BRAND_800,
  BRAND_950,
  CONTENT,
  FOOTER,
  H,
  M,
  N_200,
  N_500,
  N_700,
  N_950,
  W,
  WHITE,
  drawImageIn,
  drawPageFooters,
  drawText,
  embedLogo,
  truncate,
  type Fonts,
} from "./pdf-kit.js";

export type RosterPdfStudent = {
  rollNo: string;
  name: string;
  classLevel: number;
  sectionName: string | null;
};

export type RosterPdfData = {
  schoolName: string;
  schoolCode: string;
  title: string;
  subtitle: string;
  students: RosterPdfStudent[];
};

const ROW_H = 18;
const HEAD_H = 22;
const PAD = 8;

const COLUMNS = {
  roll: { x: M, width: 90 },
  name: { x: M + 90, width: CONTENT - 90 - 140 },
  section: { x: M + CONTENT - 140, width: 70 },
  classLevel: { x: M + CONTENT - 70, width: 70 },
};

function rect(page: PDFPage, top: number, height: number, color: RGB) {
  page.drawRectangle({ x: M, y: H - top - height, width: CONTENT, height, color });
}

function drawTableHead(page: PDFPage, fonts: Fonts, top: number) {
  rect(page, top, HEAD_H, BRAND_800);
  const baseline = top + 14.5;
  const label = (value: string, x: number) =>
    drawText(page, value, x + PAD, baseline, { font: fonts.bold, size: 7.5, color: WHITE, spacing: 0.4 });
  label("REG NO", COLUMNS.roll.x);
  label("STUDENT NAME", COLUMNS.name.x);
  label("SECTION", COLUMNS.section.x);
  label("CLASS", COLUMNS.classLevel.x);
  return top + HEAD_H;
}

/** Match students list: class → section → Reg No. */
function sortLikeStudentList(students: RosterPdfStudent[]) {
  return [...students].sort(
    (a, b) =>
      a.classLevel - b.classLevel ||
      displaySectionName(a.sectionName).localeCompare(displaySectionName(b.sectionName)) ||
      a.rollNo.localeCompare(b.rollNo, undefined, { numeric: true }),
  );
}

function groupByClass(students: RosterPdfStudent[]) {
  const map = new Map<number, RosterPdfStudent[]>();
  for (const student of students) {
    const list = map.get(student.classLevel) ?? [];
    list.push(student);
    map.set(student.classLevel, list);
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([classLevel, rows]) => ({ classLevel, students: rows }));
}

function drawRow(
  page: PDFPage,
  fonts: Fonts,
  student: RosterPdfStudent,
  top: number,
  stripe: boolean,
) {
  if (stripe) rect(page, top, ROW_H, BRAND_50);
  page.drawLine({
    start: { x: M, y: H - top - ROW_H },
    end: { x: W - M, y: H - top - ROW_H },
    thickness: 0.35,
    color: N_200,
  });
  const baseline = top + ROW_H / 2 + 2.5;
  const cell = (
    value: string,
    column: { x: number; width: number },
    font: PDFFont = fonts.regular,
    color: RGB = N_700,
  ) =>
    drawText(page, truncate(font, value || "—", 8.5, column.width - PAD * 2), column.x + PAD, baseline, {
      font,
      size: 8.5,
      color,
    });
  cell(student.rollNo || "—", COLUMNS.roll, fonts.bold, N_950);
  cell(student.name || "—", COLUMNS.name, fonts.regular, N_950);
  cell(displaySectionName(student.sectionName), COLUMNS.section);
  cell(String(student.classLevel), COLUMNS.classLevel);
  return top + ROW_H;
}

/**
 * School / class roster PDF.
 * Each class starts on a new page with school + class headers and the table header.
 */
export async function renderStudentRosterPdf(data: RosterPdfData, vitaranLogo: Buffer | null) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(data.title);
  if (vitaranLogo) pdf.setAuthor("Vitaran Learning");
  else pdf.setAuthor(data.schoolName);
  const fonts: Fonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
  };
  const logo = await embedLogo(pdf, vitaranLogo);
  const footerLabel = vitaranLogo ? "Prepared by Vitaran Learning" : data.schoolName;
  const classes = groupByClass(sortLikeStudentList(data.students));

  const pages: PDFPage[] = [];
  const limit = H - FOOTER;

  const startClassPage = (classLevel: number, count: number, firstPage: boolean) => {
    const page = pdf.addPage([W, H]);
    pages.push(page);

    if (logo) drawImageIn(page, logo as PDFImage, M, 20, 96, 40);

    drawText(page, data.schoolName, W - M, 34, {
      font: fonts.bold,
      size: 14,
      color: BRAND_950,
      align: "right",
    });
    drawText(page, `${data.schoolCode}  ·  ${data.title}`, W - M, 50, {
      font: fonts.regular,
      size: 9,
      color: N_500,
      align: "right",
    });

    page.drawLine({
      start: { x: M, y: H - 68 },
      end: { x: W - M, y: H - 68 },
      thickness: 0.75,
      color: BRAND_200,
    });

    // Class banner — every class page gets its own header
    rect(page, 78, 26, BRAND_50);
    page.drawLine({
      start: { x: M, y: H - 78 },
      end: { x: W - M, y: H - 78 },
      thickness: 0.6,
      color: BRAND_200,
    });
    page.drawLine({
      start: { x: M, y: H - 104 },
      end: { x: W - M, y: H - 104 },
      thickness: 0.6,
      color: BRAND_200,
    });
    drawText(page, `Class ${classLevel}`, M + PAD, 78 + 17, {
      font: fonts.bold,
      size: 11,
      color: BRAND_950,
    });
    drawText(
      page,
      `${count} ${count === 1 ? "student" : "students"}${firstPage ? "" : " (continued)"}`,
      W - M - PAD,
      78 + 17,
      { font: fonts.regular, size: 8.5, color: N_500, align: "right" },
    );

    return { page, y: drawTableHead(page, fonts, 112) };
  };

  if (classes.length === 0) {
    const page = pdf.addPage([W, H]);
    pages.push(page);
    if (logo) drawImageIn(page, logo, M, 20, 96, 40);
    drawText(page, data.schoolName, W - M, 36, {
      font: fonts.bold,
      size: 14,
      color: BRAND_950,
      align: "right",
    });
    drawText(page, "No students in this roster yet.", W / 2, 160, {
      font: fonts.regular,
      size: 10,
      color: N_500,
      align: "center",
    });
    drawPageFooters(pages, fonts, footerLabel);
    return Buffer.from(await pdf.save());
  }

  for (const group of classes) {
    // New page for every class
    let { page, y } = startClassPage(group.classLevel, group.students.length, true);
    let rowIndex = 0;

    for (const student of group.students) {
      if (y + ROW_H > limit) {
        ({ page, y } = startClassPage(group.classLevel, group.students.length, false));
        rowIndex = 0;
      }
      y = drawRow(page, fonts, student, y, rowIndex % 2 === 1);
      rowIndex += 1;
    }
  }

  drawPageFooters(pages, fonts, footerLabel);
  return Buffer.from(await pdf.save());
}

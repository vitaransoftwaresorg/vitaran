import { PDFDocument, StandardFonts, type PDFPage, type RGB } from "pdf-lib";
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

export type PendingSchoolsPdfRow = { code: string; name: string; detail: string };

export type PendingSchoolsPdfData = {
  title: string;
  subtitle: string;
  detailHeader: string;
  rows: PendingSchoolsPdfRow[];
};

const ROW_H = 20;
const HEAD_H = 24;
const COLUMNS = {
  no: { x: M, width: 34 },
  code: { x: M + 34, width: 84 },
  name: { x: M + 118, width: CONTENT - 118 - 150 },
  detail: { x: M + CONTENT - 150, width: 150 },
};
const PAD = 8;

function rect(page: PDFPage, top: number, height: number, color: RGB) {
  page.drawRectangle({ x: M, y: H - top - height, width: CONTENT, height, color });
}

function drawHead(page: PDFPage, fonts: Fonts, detailHeader: string, top: number) {
  rect(page, top, HEAD_H, BRAND_800);
  const baseline = top + 15.5;
  const label = (value: string, x: number) =>
    drawText(page, value, x + PAD, baseline, { font: fonts.bold, size: 8, color: WHITE, spacing: 0.5 });
  label("#", COLUMNS.no.x);
  label("SCHOOL ID", COLUMNS.code.x);
  label("SCHOOL NAME", COLUMNS.name.x);
  label(detailHeader.toUpperCase(), COLUMNS.detail.x);
  return top + HEAD_H;
}

/** Simple branded table of schools, paginated, for sending to the data entry team. */
export async function renderPendingSchoolsPdf(data: PendingSchoolsPdfData, vitaranLogo: Buffer | null) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(data.title);
  pdf.setAuthor("Vitaran Learning");
  const fonts: Fonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
  };
  const logo = await embedLogo(pdf, vitaranLogo);

  const pages: PDFPage[] = [];
  const addPage = () => {
    const page = pdf.addPage([W, H]);
    pages.push(page);
    return page;
  };

  let page = addPage();
  if (logo) drawImageIn(page, logo, M, 22, 96, 42);
  drawText(page, data.title, W - M, 42, { font: fonts.bold, size: 16, color: BRAND_950, align: "right" });
  drawText(page, data.subtitle, W - M, 58, { font: fonts.regular, size: 9, color: N_500, align: "right" });
  page.drawLine({ start: { x: M, y: H - 78 }, end: { x: W - M, y: H - 78 }, thickness: 0.75, color: BRAND_200 });

  let y = drawHead(page, fonts, data.detailHeader, 92);
  const limit = H - FOOTER;

  if (data.rows.length === 0) {
    drawText(page, "No schools pending.", W / 2, y + 40, {
      font: fonts.regular,
      size: 10,
      color: N_500,
      align: "center",
    });
  }

  data.rows.forEach((row, index) => {
    if (y + ROW_H > limit) {
      page = addPage();
      y = drawHead(page, fonts, data.detailHeader, M);
    }
    if (index % 2 === 1) rect(page, y, ROW_H, BRAND_50);
    page.drawLine({
      start: { x: M, y: H - y - ROW_H },
      end: { x: W - M, y: H - y - ROW_H },
      thickness: 0.4,
      color: N_200,
    });
    const baseline = y + ROW_H / 2 + 3;
    const cell = (value: string, column: { x: number; width: number }, font = fonts.regular, color = N_700) =>
      drawText(page, truncate(font, value, 8.5, column.width - PAD * 2), column.x + PAD, baseline, {
        font,
        size: 8.5,
        color,
      });
    cell(String(index + 1), COLUMNS.no);
    cell(row.code, COLUMNS.code, fonts.bold, N_950);
    cell(row.name, COLUMNS.name);
    cell(row.detail, COLUMNS.detail);
    y += ROW_H;
  });

  drawPageFooters(pages, fonts, "Prepared by Vitaran Learning");
  return Buffer.from(await pdf.save());
}

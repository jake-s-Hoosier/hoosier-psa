import PDFDocument from "pdfkit";
import type { Seller } from "../seller.js";

export interface AiaPdfLine {
  lineNo: number;
  description: string;
  scheduledValue: string;
  previouslyBilled: string;
  thisPeriod: string;
  stored: string;
  completedToDate: string;
  percentComplete: number;
  balanceToFinish: string;
}

export interface AiaPdfData {
  seller: Seller;
  customerName: string;
  projectName: string;
  appNo: number;
  periodTo: string;
  invoiceNumber: number | null;
  originalContract: string;
  netChangeOrders: string;
  /** Contract sum to date: original plus change orders. */
  contractSum: string;
  retainagePct: string;
  lines: AiaPdfLine[];
  /** Total completed and stored to date, before retainage. */
  grossToDate: string;
  /** Retainage held after this application (earned less released). */
  retainageHeld: string;
  retainageReleased: string;
  /** Certificates for payment on earlier applications. */
  previousCertificates: string;
  currentDue: string;
  notes: string | null;
}

const usd = (n: string | number) =>
  Number(n).toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

const MARGIN = 40;
const GREY = "#555555";

/**
 * Draws an application for payment (summary page) and a continuation sheet (schedule of values) in the
 * layout customers know from AIA G702 and G703. It is our own layout, not the copyrighted AIA form, and says so.
 */
export function renderAiaPdf(d: AiaPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: MARGIN, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = MARGIN;
    const width = doc.page.width - MARGIN * 2;

    // ---- Page 1: application for payment ---------------------------------------------------------------------
    doc
      .font("Helvetica-Bold")
      .fontSize(16)
      .text("Application and Certificate for Payment", left, MARGIN);
    doc.font("Helvetica").fontSize(9).fillColor(GREY);
    doc.text(`${d.seller.name} · ${d.seller.lines.join(", ")}`, left);
    doc.fillColor("black").moveDown(0.8);

    const facts: [string, string][] = [
      ["To (owner)", d.customerName],
      ["Project", d.projectName],
      ["From (contractor)", d.seller.name],
      ["Application no.", String(d.appNo)],
      ["Period to", day(d.periodTo)],
      ["Invoice no.", d.invoiceNumber === null ? "not yet numbered" : String(d.invoiceNumber)],
    ];
    for (const [k, v] of facts) {
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(10).text(k, left, y, { width: 140 });
      doc.font("Helvetica").text(v, left + 150, y, { width: width - 150 });
    }
    doc.moveDown(1);

    const gross = Number(d.grossToDate);
    const held = Number(d.retainageHeld);
    const contract = Number(d.contractSum);
    const earned = gross - held;
    const rows: [string, string, string][] = [
      ["1", "Original contract sum", usd(d.originalContract)],
      ["2", "Net change by change orders", usd(d.netChangeOrders)],
      ["3", "Contract sum to date (line 1 plus 2)", usd(d.contractSum)],
      [
        "4",
        "Total completed and stored to date (continuation sheet, column G)",
        usd(d.grossToDate),
      ],
      [
        "5",
        `Retainage held (${Number(d.retainagePct)}% of completed and stored, less any released)`,
        usd(d.retainageHeld),
      ],
      ["6", "Total earned less retainage (line 4 less line 5)", usd(earned)],
      ["7", "Less previous certificates for payment", usd(d.previousCertificates)],
      ["8", "CURRENT PAYMENT DUE", usd(d.currentDue)],
      ["9", "Balance to finish, including retainage (line 3 less line 6)", usd(contract - earned)],
    ];
    for (const [n, label, amt] of rows) {
      const y = doc.y + 3;
      const strong = n === "8";
      doc.font(strong ? "Helvetica-Bold" : "Helvetica").fontSize(strong ? 11 : 10);
      doc.text(n, left, y, { width: 20 });
      doc.text(label, left + 24, y, { width: width - 140 });
      doc.text(amt, left + width - 110, y, { width: 110, align: "right" });
      doc
        .moveTo(left, doc.y + 2)
        .lineTo(left + width, doc.y + 2)
        .strokeColor("#cccccc")
        .lineWidth(0.5)
        .stroke();
      doc.strokeColor("black");
      doc.y += 3;
    }
    if (Number(d.retainageReleased) > 0) {
      doc.moveDown(0.5).font("Helvetica").fontSize(9).fillColor(GREY);
      doc.text(`This application releases ${usd(d.retainageReleased)} of retainage.`, left);
      doc.fillColor("black");
    }
    if (d.notes) {
      doc.moveDown(0.5).font("Helvetica-Bold").fontSize(10).text("Notes", left);
      doc.font("Helvetica").text(d.notes, left, doc.y, { width });
    }
    doc.moveDown(2);
    doc.font("Helvetica").fontSize(9);
    doc.text(
      "The contractor certifies that, to the best of its knowledge, the work covered by this application has been completed in accordance with the contract documents.",
      left,
      doc.y,
      { width },
    );
    doc.moveDown(2);
    const sy = doc.y;
    doc
      .moveTo(left, sy)
      .lineTo(left + 240, sy)
      .stroke();
    doc
      .moveTo(left + 290, sy)
      .lineTo(left + 400, sy)
      .stroke();
    doc
      .fontSize(8)
      .fillColor(GREY)
      .text("Contractor signature", left, sy + 3);
    doc.text("Date", left + 290, sy + 3);
    doc.fillColor("black");

    // ---- Page 2+: continuation sheet ---------------------------------------------------------------------------
    doc.addPage({ size: "LETTER", margin: MARGIN, layout: "landscape" });
    const w = doc.page.width - MARGIN * 2;
    doc
      .font("Helvetica-Bold")
      .fontSize(14)
      .text("Continuation Sheet (schedule of values)", left, MARGIN);
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text(`${d.projectName} · application ${d.appNo} · period to ${day(d.periodTo)}`, left);
    doc.fillColor("black").moveDown(0.8);

    const cols = [
      { h: "Item", x: 0, w: 0.05, a: "left" as const },
      { h: "Description of work", x: 0.05, w: 0.25, a: "left" as const },
      { h: "Scheduled value", x: 0.3, w: 0.1, a: "right" as const },
      { h: "From previous", x: 0.4, w: 0.1, a: "right" as const },
      { h: "This period", x: 0.5, w: 0.1, a: "right" as const },
      { h: "Stored materials", x: 0.6, w: 0.1, a: "right" as const },
      { h: "Completed and stored", x: 0.7, w: 0.11, a: "right" as const },
      { h: "%", x: 0.81, w: 0.06, a: "right" as const },
      { h: "Balance to finish", x: 0.87, w: 0.13, a: "right" as const },
    ];
    const header = () => {
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(8);
      for (const c of cols) doc.text(c.h, left + w * c.x, y, { width: w * c.w - 4, align: c.a });
      doc.y = y + 22;
      doc
        .moveTo(left, doc.y)
        .lineTo(left + w, doc.y)
        .stroke();
      doc.y += 3;
    };
    header();
    const row = (cells: string[], bold = false) => {
      if (doc.y > doc.page.height - MARGIN - 30) {
        doc.addPage({ size: "LETTER", margin: MARGIN, layout: "landscape" });
        header();
      }
      const y = doc.y;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8);
      let tallest = 0;
      cols.forEach((c, i) => {
        doc.text(cells[i] ?? "", left + w * c.x, y, { width: w * c.w - 4, align: c.a });
        tallest = Math.max(tallest, doc.y);
        doc.y = y;
      });
      doc.y = tallest + 3;
    };
    for (const l of d.lines) {
      row([
        String(l.lineNo),
        l.description,
        usd(l.scheduledValue),
        usd(l.previouslyBilled),
        usd(l.thisPeriod),
        usd(l.stored),
        usd(l.completedToDate),
        `${l.percentComplete}%`,
        usd(l.balanceToFinish),
      ]);
    }
    doc
      .moveTo(left, doc.y)
      .lineTo(left + w, doc.y)
      .stroke();
    doc.y += 3;
    const sum = (f: (l: AiaPdfLine) => string) =>
      usd(d.lines.reduce((s, l) => s + Number(f(l)), 0));
    const sched = d.lines.reduce((s, l) => s + Number(l.scheduledValue), 0);
    const done = d.lines.reduce((s, l) => s + Number(l.completedToDate), 0);
    row(
      [
        "",
        "Totals",
        usd(sched),
        sum((l) => l.previouslyBilled),
        sum((l) => l.thisPeriod),
        sum((l) => l.stored),
        usd(done),
        sched === 0 ? "0%" : `${Math.round((done / sched) * 1000) / 10}%`,
        sum((l) => l.balanceToFinish),
      ],
      true,
    );
    doc.moveDown(1.5).font("Helvetica").fontSize(7).fillColor(GREY);
    doc.text(
      "Prepared by Hoosier PSA in the layout of AIA documents G702 and G703. This is not an AIA form. Where an owner requires the licensed AIA forms, enter these figures on them.",
      left,
      doc.y,
      { width: w },
    );

    // Page numbers.
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const page = doc.page;
      page.margins.bottom = 0; // footer sits in the bottom margin; without this pdfkit adds a blank page
      doc.font("Helvetica").fontSize(8).fillColor(GREY);
      doc.text(`Page ${i - range.start + 1} of ${range.count}`, MARGIN, page.height - MARGIN + 10, {
        width: page.width - MARGIN * 2,
        align: "right",
        lineBreak: false,
      });
    }
    doc.end();
  });
}

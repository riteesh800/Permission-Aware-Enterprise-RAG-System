import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { splitTabularRows, splitText } from "../../src/chunking/splitter.js";
import { getSettings } from "../../src/config.js";
import { extractChunks } from "../../src/ingestion/files.js";
import {
  hashPassword,
  passwordMeetsPolicy,
  verifyPassword,
} from "../../src/security/crypto.js";

describe("Unit: Crypto and Chunking", () => {
  it("test_password_hash_not_plaintext", async () => {
    const hashed = await hashPassword("DevPassw0rd!x");
    expect(hashed).not.toBe("DevPassw0rd!x");
    expect(await verifyPassword("DevPassw0rd!x", hashed)).toBe(true);
    expect(await verifyPassword("wrong-password", hashed)).toBe(false);
  });

  it("test_password_policy", () => {
    expect(passwordMeetsPolicy("short")).toBe(false);
    expect(passwordMeetsPolicy("DevPassw0rd!x")).toBe(true);
  });

  it("test_chunking_overlap_and_tables", () => {
    const text =
      "Paragraph one about policy.\n\nParagraph two about training.\n\nParagraph three about hours.";
    const chunks = splitText(text, 8, 2);
    expect(chunks.length).toBeGreaterThan(0);

    const rows = splitTabularRows(
      ["name", "salary"],
      [
        ["Alice", "1"],
        ["Bob", "2"],
      ],
      "comp",
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].content).toContain("name | salary");
  });

  it("extracts headings from docx, csv, and multi-sheet xlsx", async () => {
    const settings = getSettings();

    // CSV
    const csvBuf = Buffer.from("name,role\nAlice,Engineer\nBob,Finance\n", "utf8");
    const csvChunks = await extractChunks(csvBuf, ".csv", settings);
    expect(csvChunks.length).toBe(1);
    expect(csvChunks[0].section_title).toBe("csv");
    expect(csvChunks[0].content).toContain("name | role");
    expect(csvChunks[0].content).toContain("Alice | Engineer");

    // XLSX
    const wb = new ExcelJS.Workbook();
    const s1 = wb.addWorksheet("Budgets");
    s1.addRow(["Project", "Budget"]);
    s1.addRow(["Alpha", "100000"]);
    const s2 = wb.addWorksheet("Staff");
    s2.addRow(["Name", "Team"]);
    s2.addRow(["Carol", "HR"]);
    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const xlsxChunks = await extractChunks(xlsxBuf, ".xlsx", settings);
    expect(xlsxChunks.length).toBe(2);
    expect(xlsxChunks[0].section_title).toBe("Budgets");
    expect(xlsxChunks[0].content).toContain("Alpha | 100000");
    expect(xlsxChunks[1].section_title).toBe("Staff");
    expect(xlsxChunks[1].content).toContain("Carol | HR");

    // DOCX with Heading1 style
    const zip = new JSZip();
    zip.file(
      "word/styles.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/></w:style>
      </w:styles>`,
    );
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Section One</w:t></w:r></w:p>
          <w:p><w:r><w:t>Details inside section one.</w:t></w:r></w:p>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Section Two</w:t></w:r></w:p>
          <w:p><w:r><w:t>Details inside section two.</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
    );
    const docxBuf = await zip.generateAsync({ type: "nodebuffer" });
    const docxChunks = await extractChunks(docxBuf, ".docx", settings);
    expect(docxChunks.length).toBe(2);
    expect(docxChunks[0].section_title).toBe("Section One");
    expect(docxChunks[1].section_title).toBe("Section Two");
  });
});

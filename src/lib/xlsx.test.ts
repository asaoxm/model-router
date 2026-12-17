import { describe, expect, it } from "vitest";
import { buildXlsx, columnName, escapeXml, sheetName } from "./xlsx";
import { isWellFormedXml, readZip } from "@/test/zip";

describe("buildXlsx", () => {
  it("writes every part a spreadsheet app needs", () => {
    const bytes = buildXlsx([
      { name: "Models", columns: ["id", "price"], rows: [["a/b", 1.5]] },
      { name: "Options", columns: ["id"], rows: [] },
    ]);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);

    const entries = readZip(bytes);
    expect(Object.keys(entries).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
    ]);
    for (const xml of Object.values(entries)) expect(isWellFormedXml(xml)).toBe(true);
    expect(entries["xl/worksheets/sheet1.xml"]).toContain("<v>1.5</v>");
    expect(entries["xl/worksheets/sheet1.xml"]).toContain("a/b");
  });

  it("keeps booleans and skips empty cells", () => {
    const entries = readZip(buildXlsx([{ name: "S", columns: ["a", "b", "c"], rows: [[true, null, "x"]] }]));
    const sheet = entries["xl/worksheets/sheet1.xml"]!;
    expect(sheet).toContain('t="b"><v>1</v>');
    expect(sheet).not.toContain('r="B2"');
    expect(sheet).toContain("<t xml:space=\"preserve\">x</t>");
  });

  it("strips characters Excel rejects in tab names", () => {
    const entries = readZip(buildXlsx([{ name: "a/b:c*[d]", columns: ["x"], rows: [] }]));
    expect(entries["xl/workbook.xml"]).toContain('name="a b c  d"');
  });
});

describe("helpers", () => {
  it("maps column indexes to spreadsheet letters", () => {
    expect(columnName(0)).toBe("A");
    expect(columnName(25)).toBe("Z");
    expect(columnName(26)).toBe("AA");
    expect(columnName(701)).toBe("ZZ");
    expect(columnName(702)).toBe("AAA");
  });

  it("truncates long sheet names to 31 characters", () => {
    expect(sheetName("x".repeat(40))).toHaveLength(31);
    expect(sheetName("")).toBe("Sheet");
  });

  it("escapes XML text", () => {
    expect(escapeXml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&apos;");
  });
});

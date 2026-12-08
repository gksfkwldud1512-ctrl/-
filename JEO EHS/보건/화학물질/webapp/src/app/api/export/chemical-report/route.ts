import ExcelJS from "exceljs";
import { getChemicalReportData, type ChemicalReportProduct } from "@/lib/db/repo";
import { MATERIAL_TYPE_LABEL, REVIEW_STATUS_LABEL } from "@/lib/format";
import { INDUSTRIAL_SAFETY_ACT_CATEGORIES, getCategoryLabel } from "@/lib/law/categories";
import { LAW_REGISTRY, LAW_REGISTRY_CHECKED_AT, getRegistryEntry, withVerifyMark } from "@/lib/law/registry";
import type { MaterialType } from "@/lib/db/schema";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
const SECTION_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
const HIT_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEE2E2" } };
const WARN_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
const THIN: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFD4D4D8" } },
  bottom: { style: "thin", color: { argb: "FFD4D4D8" } },
  left: { style: "thin", color: { argb: "FFD4D4D8" } },
  right: { style: "thin", color: { argb: "FFD4D4D8" } },
};

/** 제품 1건의 법령 해당 요약 — 성분 판정을 OR 집계한다. */
function summarizeProduct(p: ChemicalReportProduct) {
  const chemIngredients = p.ingredients.filter((i) => i.chemicalsActFlag);
  // 화관법 카테고리는 기준 함량을 넘은 성분의 것만 센다(CAS만 일치하고 기준 미만인 성분은 제외).
  const chemCategories = new Set(chemIngredients.flatMap((i) => i.chemicalsActCategories));
  const industrial = new Set(p.ingredients.flatMap((i) => i.industrialCategories));
  const lawKeys = ["MSDS", ...chemCategories, ...INDUSTRIAL_SAFETY_ACT_CATEGORIES.map((c) => c.key).filter((k) => industrial.has(k))];
  const records = lawKeys
    .map((k) => getRegistryEntry(k)?.recordShort ?? "")
    .filter((r) => r !== "");
  return {
    chemFlag: chemIngredients.length > 0,
    chemIngredientNames: chemIngredients.map((i) => i.ingredientName),
    chemCategories,
    industrial,
    lawKeys,
    records: Array.from(new Set(records)),
  };
}

function styleHeaderRow(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  row.height = 30;
  row.eachCell((c) => {
    c.fill = HEADER_FILL;
    c.border = THIN;
  });
}

function borderAll(row: ExcelJS.Row, wrap = true) {
  row.eachCell({ includeEmpty: true }, (c) => {
    c.border = THIN;
    c.alignment = { vertical: "top", wrapText: wrap };
  });
}

function sectionTitle(sheet: ExcelJS.Worksheet, text: string, span: number) {
  const row = sheet.addRow([text]);
  sheet.mergeCells(row.number, 1, row.number, span);
  row.font = { bold: true, size: 12 };
  row.getCell(1).fill = SECTION_FILL;
  row.height = 22;
  return row;
}

const departmentLabel = (d: string, t: MaterialType) => (t === "raw" ? "공통(원재료)" : d);

/** 화학물질 사용현황 · 법령 해당 · 대장 의무 · 법령 개정현황 요약보고서(엑셀). */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const departmentFilter = searchParams.get("department") || "";
  const materialFilter = (searchParams.get("materialType") || "") as MaterialType | "";

  const { products: allProducts, pendingCount } = await getChemicalReportData();
  const products = allProducts
    .filter((p) => !materialFilter || p.materialType === materialFilter)
    .filter((p) => !departmentFilter || p.department === departmentFilter)
    .sort(
      (a, b) =>
        (a.materialType === b.materialType ? 0 : a.materialType === "raw" ? -1 : 1) ||
        a.department.localeCompare(b.department, "ko") ||
        a.workProcess.localeCompare(b.workProcess, "ko") ||
        a.productName.localeCompare(b.productName, "ko")
    );
  const summaries = new Map(products.map((p) => [p.mixtureId, summarizeProduct(p)]));

  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
  const scopeText = [
    departmentFilter ? `부서: ${departmentFilter}` : "부서: 전체",
    materialFilter ? `자재구분: ${MATERIAL_TYPE_LABEL[materialFilter]}` : "자재구분: 전체",
  ].join(" / ");

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "JEO EH&S 관리시스템";
  workbook.created = new Date();

  // ───────────── 1. 요약보고서 ─────────────
  const sum = workbook.addWorksheet("요약보고서", { views: [{ showGridLines: false }] });
  sum.columns = [{ width: 30 }, { width: 22 }, { width: 34 }, { width: 46 }, { width: 50 }, { width: 14 }, { width: 44 }];

  const title = sum.addRow(["화학물질 사용현황 및 관련 법령 요약보고서"]);
  sum.mergeCells(title.number, 1, title.number, 7);
  title.font = { bold: true, size: 16 };
  title.height = 28;
  sum.addRow([`작성일: ${today}`, "", `범위: ${scopeText}`]);
  sum.addRow([
    `※ 대상: MSDS 검토가 확정된 제품(실제 사용 등록분). 검토 대기 ${pendingCount}건은 제외. 법령 개정정보 조사일 ${LAW_REGISTRY_CHECKED_AT} — "확인 필요" 표시 항목은 국가법령정보센터 원문 대조 후 확정할 것.`,
  ]);
  sum.mergeCells(sum.lastRow!.number, 1, sum.lastRow!.number, 7);
  sum.lastRow!.font = { italic: true, size: 9, color: { argb: "FF6B7280" } };
  sum.lastRow!.alignment = { wrapText: true };
  sum.lastRow!.height = 30;
  sum.addRow([]);

  // 1-1 핵심 지표
  sectionTitle(sum, "1. 핵심 지표", 7);
  const count = (fn: (p: ChemicalReportProduct) => boolean) => products.filter(fn).length;
  const kpis: [string, number][] = [
    ["사용 화학제품(확정) 수", products.length],
    ["  └ 원재료", count((p) => p.materialType === "raw")],
    ["  └ 부자재", count((p) => p.materialType === "auxiliary")],
    ["화관법 유해화학물질 함유 제품", count((p) => summaries.get(p.mixtureId)!.chemFlag)],
    ...INDUSTRIAL_SAFETY_ACT_CATEGORIES.map(
      (c) => [`산안법 ${c.label} 해당 제품`, count((p) => summaries.get(p.mixtureId)!.industrial.has(c.key))] as [string, number]
    ),
    ["MSDS 재개정 확인 필요", count((p) => p.reviewStatus === "needs_check")],
    ["MSDS 개정일 미입력", count((p) => p.reviewStatus === "no_date")],
  ];
  for (const [label, value] of kpis) {
    const r = sum.addRow([label, value]);
    borderAll(r, false);
    r.getCell(2).alignment = { horizontal: "center" };
    if (value > 0 && /유해|해당|확인|미입력/.test(label)) r.getCell(2).fill = HIT_FILL;
  }
  sum.addRow([]);

  // 1-2 부서별 현황
  sectionTitle(sum, "2. 부서별 · 자재구분별 사용 현황", 7);
  styleHeaderRow(sum.addRow(["부서", "자재구분", "제품 수", "화관법 유해화학물질 함유", "산안법 해당(제품 수)", "개정확인 필요", "대장·기록 대상"]));
  const deptGroups = new Map<string, ChemicalReportProduct[]>();
  for (const p of products) {
    const key = `${departmentLabel(p.department, p.materialType)}||${p.materialType}`;
    deptGroups.set(key, [...(deptGroups.get(key) ?? []), p]);
  }
  for (const [key, list] of deptGroups) {
    const [dept, type] = key.split("||") as [string, MaterialType];
    const sums = list.map((p) => summaries.get(p.mixtureId)!);
    const chem = sums.filter((s) => s.chemFlag).length;
    const industrialText = INDUSTRIAL_SAFETY_ACT_CATEGORIES.map((c) => [c, sums.filter((s) => s.industrial.has(c.key)).length] as const)
      .filter(([, n]) => n > 0)
      .map(([c, n]) => `${c.label.replace(" 대상 유해인자", "")} ${n}`)
      .join(", ");
    const records = Array.from(new Set(sums.flatMap((s) => s.records)));
    const r = sum.addRow([
      dept,
      MATERIAL_TYPE_LABEL[type],
      list.length,
      chem,
      industrialText || "-",
      list.filter((p) => p.reviewStatus !== "ok").length,
      records.join("\n"),
    ]);
    borderAll(r);
    if (chem > 0) r.getCell(4).fill = HIT_FILL;
  }
  if (deptGroups.size === 0) sum.addRow(["(해당 범위에 확정된 제품이 없습니다)"]);
  sum.addRow([]);

  // 1-3 법령별 대장 의무 · 개정 현황
  sectionTitle(sum, "3. 관련 법령별 해당 여부 · 대장(기록) 의무 · 최근 개정", 7);
  styleHeaderRow(sum.addRow(["분류", "소관 법령", "근거 조문", "대장·기록 의무", "최근 개정(공포·시행)", "해당 제품 수", "비고 / 진행 중 개정"]));
  for (const law of LAW_REGISTRY) {
    const n =
      law.key === "MSDS"
        ? products.length
        : products.filter((p) => summaries.get(p.mixtureId)!.lawKeys.includes(law.key)).length;
    const r = sum.addRow([
      law.label,
      law.act,
      law.basis,
      withVerifyMark(law.recordDuty, law.recordVerified),
      withVerifyMark(law.latestRevision, law.revisionVerified),
      n,
      [law.revisionNote, law.sourceUrl].filter(Boolean).join("\n"),
    ]);
    borderAll(r);
    r.getCell(6).alignment = { horizontal: "center", vertical: "top" };
    if (n > 0) {
      r.getCell(1).fill = HIT_FILL;
      r.getCell(6).fill = HIT_FILL;
      r.getCell(6).font = { bold: true };
    }
    if (!law.recordVerified) r.getCell(4).fill = WARN_FILL;
    if (!law.revisionVerified) r.getCell(5).fill = WARN_FILL;
  }
  const legend = sum.addRow(["※ 노란 칸 = 법령 원문 대조 전(확인 필요), 붉은 칸 = 해당 제품 있음"]);
  sum.mergeCells(legend.number, 1, legend.number, 7);
  legend.font = { size: 9, color: { argb: "FF6B7280" } };

  // ───────────── 2. 부서별 자재 목록(제품 단위 전체 표) ─────────────
  const list = workbook.addWorksheet("부서별 자재 목록", { views: [{ state: "frozen", ySplit: 1, xSplit: 4 }] });
  list.columns = [
    { header: "부서", key: "department", width: 16 },
    { header: "공정", key: "workProcess", width: 14 },
    { header: "자재구분", key: "materialType", width: 10 },
    { header: "제품명", key: "productName", width: 30 },
    { header: "제조사(공급사)", key: "manufacturer", width: 22 },
    { header: "성분 수", key: "ingredientCount", width: 8 },
    { header: "화관법 유해화학물질", key: "chem", width: 12 },
    { header: "화관법 해당 성분", key: "chemNames", width: 28 },
    { header: "화관법 분류", key: "chemCats", width: 20 },
    ...INDUSTRIAL_SAFETY_ACT_CATEGORIES.map((c) => ({ header: c.label, key: c.key, width: 13 })),
    { header: "해당 법령 요약", key: "laws", width: 40 },
    { header: "대장·기록 대상", key: "records", width: 34 },
    { header: "MSDS 개정일", key: "revisionDate", width: 13 },
    { header: "개정확인", key: "reviewStatus", width: 14 },
  ];
  styleHeaderRow(list.getRow(1));
  for (const p of products) {
    const s = summaries.get(p.mixtureId)!;
    const row = list.addRow({
      department: departmentLabel(p.department, p.materialType),
      workProcess: p.workProcess,
      materialType: MATERIAL_TYPE_LABEL[p.materialType],
      productName: p.productName,
      manufacturer: p.manufacturer ?? "",
      ingredientCount: p.ingredients.length,
      chem: s.chemFlag ? "O" : "X",
      chemNames: s.chemIngredientNames.join(", "),
      chemCats: Array.from(s.chemCategories).map(getCategoryLabel).join(", "),
      ...Object.fromEntries(INDUSTRIAL_SAFETY_ACT_CATEGORIES.map((c) => [c.key, s.industrial.has(c.key) ? "O" : "X"])),
      laws: s.lawKeys.map((k) => getRegistryEntry(k)?.label ?? k).join(", "),
      records: s.records.join("\n"),
      revisionDate: p.revisionDate ?? "",
      reviewStatus: REVIEW_STATUS_LABEL[p.reviewStatus],
    });
    borderAll(row);
    row.eachCell((cell) => {
      if (cell.value === "O") {
        cell.fill = HIT_FILL;
        cell.font = { bold: true, color: { argb: "FF991B1B" } };
      }
      if (cell.value === "O" || cell.value === "X") cell.alignment = { horizontal: "center", vertical: "top" };
    });
    if (p.reviewStatus !== "ok") row.getCell("reviewStatus").fill = WARN_FILL;
  }
  list.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: list.columns.length } };

  // ───────────── 3. 성분 상세 ─────────────
  const detail = workbook.addWorksheet("성분 상세", { views: [{ state: "frozen", ySplit: 1 }] });
  detail.columns = [
    { header: "부서", key: "department", width: 16 },
    { header: "공정", key: "workProcess", width: 14 },
    { header: "자재구분", key: "materialType", width: 10 },
    { header: "제품명", key: "productName", width: 28 },
    { header: "성분명", key: "ingredientName", width: 28 },
    { header: "CAS번호", key: "casNo", width: 14 },
    { header: "함유량(%)", key: "content", width: 12 },
    { header: "화관법 유해화학물질", key: "chem", width: 12 },
    { header: "화관법 분류(CAS 매칭)", key: "chemCats", width: 22 },
    ...INDUSTRIAL_SAFETY_ACT_CATEGORIES.map((c) => ({ header: c.label, key: c.key, width: 13 })),
  ];
  styleHeaderRow(detail.getRow(1));
  for (const p of products) {
    for (const ing of p.ingredients) {
      const row = detail.addRow({
        department: departmentLabel(p.department, p.materialType),
        workProcess: p.workProcess,
        materialType: MATERIAL_TYPE_LABEL[p.materialType],
        productName: p.productName,
        ingredientName: ing.ingredientName,
        casNo: ing.casNo ?? "",
        content: ing.contentPercentRaw ?? "",
        chem: ing.chemicalsActFlag ? "O" : "X",
        chemCats: ing.chemicalsActCategories.map(getCategoryLabel).join(", "),
        ...Object.fromEntries(
          INDUSTRIAL_SAFETY_ACT_CATEGORIES.map((c) => [c.key, ing.industrialCategories.includes(c.key) ? "O" : "X"])
        ),
      });
      borderAll(row, false);
      row.eachCell((cell) => {
        if (cell.value === "O") {
          cell.fill = HIT_FILL;
          cell.font = { bold: true, color: { argb: "FF991B1B" } };
        }
        if (cell.value === "O" || cell.value === "X") cell.alignment = { horizontal: "center" };
      });
    }
  }
  detail.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: detail.columns.length } };

  const buffer = await workbook.xlsx.writeBuffer();
  const fileName = `화학물질_요약보고서_${departmentFilter || "전체"}_${today}.xlsx`;

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    },
  });
}

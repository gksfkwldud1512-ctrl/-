/**
 * 엑셀 요약보고서용 "법령 · 대장(기록) 의무 · 최근 개정" 참고표.
 *
 * ⚠ 이 파일의 조문·대장 의무·개정일은 담당자 검토용 요약이다. 법령 원문(국가법령정보센터) 대조 전에는
 *   단정하지 않으며, 원문을 확인한 항목만 recordVerified/revisionVerified 를 true 로 바꾼다.
 *   보고서에는 이 플래그에 따라 "확인 필요" 문구가 자동으로 붙는다.
 *
 * key: 보고서 집계 키. 화관법 5종은 reference_substances.sourceCategories 값, 산안법 4종은
 *      categoryVerdicts.category 값과 같다. "MSDS"는 확정된 모든 제품에 적용하는 공통 항목.
 */

export type LawRegistryEntry = {
  key: string;
  label: string; // 보고서 표시명
  act: string; // 소관 법령
  basis: string; // 관련 조문(요약)
  recordDuty: string; // 대장·기록 의무 요약
  recordShort: string; // 제품별 표에 들어갈 짧은 이름 ("" 이면 별도 대장 없음으로 표시)
  recordVerified: boolean; // 대장 의무를 원문으로 확인했는지
  latestRevision: string; // 소관 법령(또는 고시)의 최근 개정 정보
  revisionVerified: boolean; // 개정 정보를 원문으로 확인했는지
  revisionNote: string; // 진행 중인 개정안 등 참고
  sourceUrl: string;
};

/** 개정 정보를 마지막으로 조사한 날짜 — 보고서 머리말에 표시한다. 법령 정보를 갱신하면 같이 바꾼다. */
export const LAW_REGISTRY_CHECKED_AT = "2026-12-09";

const LAW_GO_KR = "https://www.law.go.kr/법령/";

const OSHA_REVISION = "산업안전보건법 [시행 2026.10.27, 법률 제22122호] / 시행규칙 [시행 2026.8.1, 고용노동부령 제477호(2026.7.28)]";
const OSHA_REVISION_NOTE = "시행규칙 개정안 입법예고(고용노동부공고 제2026-452호, 2026.9.23) 진행 중 — 확정 여부 확인 필요";
const STD_RULE_REVISION = "산업안전보건기준에 관한 규칙 — 최근 개정일 확인 필요";
const CHEM_REVISION = "화학물질관리법 — 2025.8.7 개편 시행(법률 제20231호, 2024.2.6 공포: 유독물질 → 인체급성·인체만성·생태유해성물질), 이후 2025.10.1 개정(소관부처 명칭 등)";
const CHEM_NOTE = "인체등유해성물질 65종 신규지정 행정예고(화학물질안전원공고 제2026-104·105호, 2026.10.16) — 확정 시 판정 결과가 바뀔 수 있음";

export const LAW_REGISTRY: LawRegistryEntry[] = [
  {
    key: "MSDS",
    label: "물질안전보건자료(MSDS) 대상물질",
    act: "산업안전보건법",
    basis: "법 제114조(MSDS 게시·비치, 근로자 교육)",
    recordDuty: "MSDS 게시·비치 및 대상물질 취급 근로자 교육, 교육 실시 기록 보존",
    recordShort: "MSDS 비치·교육기록",
    recordVerified: false,
    latestRevision: OSHA_REVISION,
    revisionVerified: false,
    revisionNote: OSHA_REVISION_NOTE,
    sourceUrl: `${LAW_GO_KR}산업안전보건법`,
  },
  {
    key: "관리대상유해물질",
    label: "관리대상유해물질",
    act: "산업안전보건법",
    basis: "산업안전보건기준에 관한 규칙 제3편 제1장, 별표 12",
    recordDuty: "설비·국소배기·보호구 등 조치 의무. 별도 법정 '대장' 규정은 없는 것으로 보이며 작업환경측정·특수건강진단 기록과 연계 관리",
    recordShort: "",
    recordVerified: false,
    latestRevision: STD_RULE_REVISION,
    revisionVerified: false,
    revisionNote: "",
    sourceUrl: `${LAW_GO_KR}산업안전보건기준에관한규칙`,
  },
  {
    key: "특별관리물질",
    label: "특별관리물질",
    act: "산업안전보건법",
    basis: "산업안전보건기준에 관한 규칙 제439조(취급일지), 제440조(근로자 고지)",
    recordDuty: "특별관리물질 취급일지 작성(물질명·사용량·작업내용 등), 근로자에게 특별관리물질임을 고지",
    recordShort: "특별관리물질 취급일지",
    recordVerified: false,
    latestRevision: STD_RULE_REVISION,
    revisionVerified: false,
    revisionNote: "",
    sourceUrl: `${LAW_GO_KR}산업안전보건기준에관한규칙`,
  },
  {
    key: "작업환경측정",
    label: "작업환경측정 대상 유해인자",
    act: "산업안전보건법",
    basis: "법 제125조, 시행규칙 별표 21, 법 제164조(서류 보존)",
    recordDuty: "작업환경측정 실시 및 결과 보고·보존(일반 5년, 발암성 확인물질 30년)",
    recordShort: "작업환경측정 결과 보존",
    recordVerified: false,
    latestRevision: OSHA_REVISION,
    revisionVerified: false,
    revisionNote: OSHA_REVISION_NOTE,
    sourceUrl: `${LAW_GO_KR}산업안전보건법시행규칙`,
  },
  {
    key: "특수건강진단",
    label: "특수건강진단 대상 유해인자",
    act: "산업안전보건법",
    basis: "법 제130조, 시행규칙 별표 22·24, 법 제164조(서류 보존)",
    recordDuty: "특수건강진단 실시 및 결과 보존(일반 5년, 발암성 확인물질 30년), 대상 근로자 명단 관리",
    recordShort: "특수건강진단 결과 보존",
    recordVerified: false,
    latestRevision: OSHA_REVISION,
    revisionVerified: false,
    revisionNote: OSHA_REVISION_NOTE,
    sourceUrl: `${LAW_GO_KR}산업안전보건법시행규칙`,
  },
  {
    key: "인체유해성",
    label: "인체등유해성물질(유해화학물질)",
    act: "화학물질관리법",
    basis: "법 제2조(유해화학물질), 제13조(취급기준), 제16조(표시), 제24조(취급시설)",
    recordDuty: "취급기준·표시·취급시설 기준 준수, 취급량에 따라 영업허가·화학물질 통계조사 등 대상 — 취급(사용) 기록 관리 범위는 확인 필요",
    recordShort: "유해화학물질 취급기록(확인 필요)",
    recordVerified: false,
    latestRevision: CHEM_REVISION,
    revisionVerified: false,
    revisionNote: CHEM_NOTE,
    sourceUrl: `${LAW_GO_KR}화학물질관리법`,
  },
  {
    key: "사고대비",
    label: "사고대비물질(유해화학물질)",
    act: "화학물질관리법",
    basis: "법 제39조(사고대비물질 지정), 제23조(화학사고예방관리계획서)",
    recordDuty: "규정수량 이상 취급 시 화학사고예방관리계획서 등 — 취급량 기준 확인 필요",
    recordShort: "사고대비물질 취급량 관리(확인 필요)",
    recordVerified: false,
    latestRevision: CHEM_REVISION,
    revisionVerified: false,
    revisionNote: "",
    sourceUrl: `${LAW_GO_KR}화학물질관리법`,
  },
  {
    key: "제한금지허가",
    label: "제한·금지·허가물질",
    act: "화학물질관리법 / 화학물질의 등록 및 평가 등에 관한 법률",
    basis: "화평법 제27조 등(지정), 화관법 제18~20조(취급 제한·금지·허가)",
    recordDuty: "해당 용도 취급 금지·제한, 허가물질은 허가 후 취급",
    recordShort: "제한·금지·허가물질 관리(확인 필요)",
    recordVerified: false,
    latestRevision: CHEM_REVISION,
    revisionVerified: false,
    revisionNote: "",
    sourceUrl: `${LAW_GO_KR}화학물질관리법`,
  },
  {
    key: "중점관리",
    label: "중점관리물질",
    act: "화학물질의 등록 및 평가 등에 관한 법률",
    basis: "화평법상 중점관리물질 지정·고시",
    recordDuty: "함유 제품 정보 제공·신고 등 — 사용 사업장 의무 범위 확인 필요",
    recordShort: "",
    recordVerified: false,
    latestRevision: "화평법 — 2025.8.7 개편 시행, 이후 2025.10.1 개정(소관부처 명칭 등)",
    revisionVerified: false,
    revisionNote: "",
    sourceUrl: `${LAW_GO_KR}화학물질의등록및평가등에관한법률`,
  },
  {
    key: "잔류성오염",
    label: "잔류성오염물질",
    act: "잔류성오염물질 관리법",
    basis: "잔류성오염물질 관리법(지정물질)",
    recordDuty: "제조·수입·사용 제한 — 사용 사업장 기록 의무 범위 확인 필요",
    recordShort: "",
    recordVerified: false,
    latestRevision: "최근 개정일 확인 필요",
    revisionVerified: false,
    revisionNote: "",
    sourceUrl: `${LAW_GO_KR}잔류성오염물질관리법`,
  },
];

export function getRegistryEntry(key: string): LawRegistryEntry | undefined {
  return LAW_REGISTRY.find((e) => e.key === key);
}

/** 원문 확인 전이면 "(확인 필요)"를 붙인다. */
export function withVerifyMark(text: string, verified: boolean): string {
  if (verified || text.includes("확인 필요")) return text;
  return `${text} (확인 필요)`;
}

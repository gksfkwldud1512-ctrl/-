/**
 * 목록 화면 상단의 "엑셀 요약보고서 출력" 패널.
 * 부서·자재구분을 고른 뒤 다운로드하면 /api/export/chemical-report 가 xlsx 를 내려준다.
 * 일반 GET form 이라 클라이언트 JS 없이 동작한다.
 */
export function ExcelReportPanel({
  departments,
  confirmedCount,
  pendingCount,
}: {
  departments: string[];
  confirmedCount: number;
  pendingCount: number;
}) {
  return (
    <section className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-5 py-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-[240px] flex-1">
          <h2 className="text-base font-semibold text-zinc-900">📊 엑셀 요약보고서 출력</h2>
          <p className="mt-1 text-xs text-zinc-600">
            실제 사용 중인 화학물질(확정 {confirmedCount}건)을 부서·자재별로 분류한 전체 표와, 관련 법령 해당 여부 ·
            대장(기록) 의무 · 최근 개정 현황을 한 파일로 만듭니다.
            {pendingCount > 0 && <span className="text-amber-700"> 검토 대기 {pendingCount}건은 제외됩니다.</span>}
          </p>
        </div>
        <form method="GET" action="/api/export/chemical-report" className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-zinc-600">
            부서
            <select name="department" defaultValue="" className="h-9 rounded-md border border-zinc-300 bg-white px-2 text-sm">
              <option value="">전체 부서</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d === "공통" ? "공통(원재료)" : d}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-zinc-600">
            자재구분
            <select name="materialType" defaultValue="" className="h-9 rounded-md border border-zinc-300 bg-white px-2 text-sm">
              <option value="">전체</option>
              <option value="raw">원재료</option>
              <option value="auxiliary">부자재</option>
            </select>
          </label>
          <button
            type="submit"
            className="h-9 rounded-md bg-emerald-700 px-4 text-sm font-medium text-white hover:bg-emerald-800"
          >
            엑셀 보고서 다운로드
          </button>
        </form>
      </div>
      <p className="mt-2 text-[11px] text-zinc-500">
        시트 구성: ① 요약보고서(핵심지표·부서별 현황·법령별 대장 의무/개정) ② 부서별 자재 목록 ③ 성분 상세 — 법령 항목 중
        &quot;확인 필요&quot;는 원문 대조 전 참고 정보입니다.
      </p>
    </section>
  );
}

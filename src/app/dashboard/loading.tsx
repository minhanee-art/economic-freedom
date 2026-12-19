export default function DashboardLoading() {
  return (
    <div className="space-y-5">
      {/* 요약 헤더 스켈레톤 */}
      <div
        className="panel px-6 py-6"
      >
        <div className="mb-5 flex items-start justify-between animate-pulse">
          <div className="space-y-2.5">
            <div className="h-3 w-20 bg-hairline" />
            <div className="h-8 w-44 bg-hairline" />
          </div>
          <div className="h-7 w-24 bg-hairline" />
        </div>
        <div className="grid grid-cols-3 gap-4 animate-pulse">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2">
              <div className="h-3 w-12 bg-hairline" />
              <div className="h-4 w-16 bg-hairline" />
            </div>
          ))}
        </div>
      </div>

      {/* 차트 카드 스켈레톤 */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {[0, 1].map((i) => (
          <div
            key={i}
            className="panel panel-pad"
          >
            <div className="h-4 w-28 bg-hairline animate-pulse" />
            <div className="mt-4 h-40 bg-hairline animate-pulse" />
          </div>
        ))}
      </div>

      {/* 종목 리스트 스켈레톤 */}
      <div className="space-y-2">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="flex overflow-hidden panel"
          >
            <div className="flex-1 space-y-2 px-4 py-3 animate-pulse">
              <div className="flex items-center justify-between">
                <div className="space-y-1.5">
                  <div className="h-4 w-32 bg-hairline" />
                  <div className="h-3 w-16 bg-hairline" />
                </div>
                <div className="space-y-1.5 text-right">
                  <div className="ml-auto h-4 w-20 bg-hairline" />
                  <div className="ml-auto h-3 w-24 bg-hairline" />
                </div>
              </div>
              <div className="flex gap-1.5">
                <div className="h-5 w-14 bg-hairline" />
                <div className="h-5 w-16 bg-hairline" />
                <div className="h-5 w-20 bg-hairline" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

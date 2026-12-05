export default function Loading() {
  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="正在加载工序卡">
      <div className="h-3 w-24 rounded bg-slate-200" />
      <div className="rounded-lg border border-line bg-white p-4">
        <div className="flex items-center justify-between">
          <div className="h-5 w-64 rounded bg-slate-200" />
          <div className="h-6 w-20 rounded bg-slate-100" />
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-14 rounded bg-slate-100" />
          ))}
        </div>
      </div>
      <div className="rounded-lg border border-line bg-white p-4">
        <div className="h-3 w-28 rounded bg-slate-200" />
        <div className="mt-3 space-y-2">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
            <div key={i} className="h-9 rounded bg-slate-100" />
          ))}
        </div>
      </div>
      <div className="rounded-lg border border-line bg-white p-4">
        <div className="h-3 w-24 rounded bg-slate-200" />
        <div className="mt-3 h-24 rounded bg-slate-100" />
      </div>
    </div>
  );
}

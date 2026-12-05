export default function Loading() {
  return (
    <div className="space-y-4 animate-pulse" aria-busy="true" aria-label="正在加载核对页">
      <div className="h-3 w-24 rounded bg-slate-200" />
      <div className="rounded-lg border border-line bg-white p-4">
        <div className="h-5 w-56 rounded bg-slate-200" />
        <div className="mt-3 h-3 w-80 rounded bg-slate-100" />
      </div>
      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <div className="space-y-3 rounded-lg border border-line bg-white p-4">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <div className="h-3 w-24 rounded bg-slate-200" />
              <div className="h-8 flex-1 rounded bg-slate-100" />
              <div className="h-3 w-12 rounded bg-slate-100" />
            </div>
          ))}
        </div>
        <div className="rounded-lg border border-line bg-white p-4">
          <div className="h-3 w-20 rounded bg-slate-200" />
          <div className="mt-3 h-64 rounded bg-slate-100" />
        </div>
      </div>
    </div>
  );
}

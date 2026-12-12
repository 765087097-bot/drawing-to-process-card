/**
 * 画布上每个模块的统一「分节条」：编号 + 模块名 + 一句话职责 + 回到顶部。
 *
 * 单页台面上没有换页动作，靠这条细线把七个模块分隔开，
 * 让人一眼看出「这是一张纸上的第几节」，而不是一堆卡片堆在一起。
 */
export default function CanvasBlock({
  id,
  num,
  label,
  note,
  children,
}: {
  id: string;
  num: string;
  label: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-[72px] pt-5">
      <div className="mb-2.5 flex items-center gap-2.5">
        <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-ink text-[10px] font-semibold tabular-nums text-white">
          {num}
        </span>
        <span className="shrink-0 text-[12px] font-medium tracking-wide text-slate-700">{label}</span>
        {note && <span className="hidden truncate text-[11px] text-slate-400 sm:inline">{note}</span>}
        <span className="h-px flex-1 bg-line" />
        <a href="#top" className="shrink-0 text-[11px] text-slate-300 transition hover:text-brand">
          顶部 ↑
        </a>
      </div>
      {children}
    </section>
  );
}

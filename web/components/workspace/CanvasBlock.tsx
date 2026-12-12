/**
 * 画布上每个模块的「分节条」：编号 + 模块名 + 一句话职责 + 回到顶部。
 *
 * 它黏在顶栏下面：一张台面很长，滚到第 6 节时仍然能看到「现在在哪一节」，
 * 不用回头找左栏。标题只在这里出现一次，分区内部的大标题收进无障碍文本，
 * 页面就不会每节都顶着两行大字，看着像文档而不像工作台。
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
    <section id={id} className="scroll-mt-[52px]">
      <div className="sticky top-[52px] z-20 -mx-2 mb-2 flex items-center gap-2 bg-canvas/85 px-2 py-1.5 backdrop-blur">
        <span className="grid h-[17px] min-w-[17px] place-items-center rounded-[5px] bg-white px-1 text-[10px] font-semibold tabular-nums text-slate-400 ring-1 ring-line">
          {num}
        </span>
        <span className="shrink-0 text-[12px] font-medium tracking-wide text-slate-600">{label}</span>
        {note && <span className="hidden truncate text-[11px] text-slate-400 lg:inline">· {note}</span>}
        <span className="h-px flex-1 bg-line/70" />
        <a href="#top" className="shrink-0 text-[10.5px] text-slate-300 transition hover:text-brand">
          顶部 ↑
        </a>
      </div>
      {children}
    </section>
  );
}

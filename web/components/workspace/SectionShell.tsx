import type { ReactNode } from 'react';

/**
 * 单页工作台里的一个分区外壳。
 *
 * 只用两件事：给锚点一个 id、给吸顶导航留出上边距。
 * 标题写在各 section 自己身上（它们的 h1 就是这一块的名字），
 * 这里不重复渲染标题，避免一页出现两层标题。
 */
export default function SectionShell({
  id,
  children,
  first,
}: {
  id: string;
  children: ReactNode;
  first?: boolean;
}) {
  return (
    <section
      id={id}
      className={`scroll-mt-[96px] ${first ? 'mt-5' : 'mt-10 border-t border-line pt-8'}`}
      aria-label={id}
    >
      {children}
    </section>
  );
}

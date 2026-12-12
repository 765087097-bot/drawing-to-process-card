import { redirect } from 'next/navigation';
import ChatClient from '@/components/ChatClient';
import { currentRole } from '@/lib/env';
import { can, ROLE_LABEL } from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

/**
 * 只读问答页。
 *
 * 权限与「查看工序卡详情」一致：销售/访客看不到工艺内容，也就不该问得到。
 * 页面本身不含任何写操作，接口层也只挂只读工具（见 lib/ai/chat-tools.ts）。
 */
export default async function ChatPage({
  searchParams,
}: {
  searchParams?: { drawingId?: string; cardId?: string };
}) {
  const role = currentRole();
  if (!can(role, 'viewCardDetail')) redirect('/');

  return (
    <ChatClient
      roleLabel={ROLE_LABEL[role]}
      context={{
        drawingId: searchParams?.drawingId,
        cardId: searchParams?.cardId,
      }}
    />
  );
}

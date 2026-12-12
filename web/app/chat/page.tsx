import { redirect } from 'next/navigation';
import ChatClient from '@/components/ChatClient';
import { currentRole } from '@/lib/env';
import { can, ROLE_LABEL } from '@/lib/auth/roles';
import { listModels } from '@/lib/ai/models';
import { SKILLS } from '@/lib/ai/skills';

export const dynamic = 'force-dynamic';

/**
 * 问答工作台。
 *
 * 权限与「查看工序卡详情」一致：销售/访客看不到工艺内容，也就不该问得到。
 * 页面本身不含任何写操作，接口层也只挂只读工具（见 lib/ai/chat-tools.ts）。
 *
 * 模型/技能清单在这里（服务端）算出来再传给客户端：配置缺失的模型会带
 * configured=false 与 reason，界面直接显示"未配置"，而不是让用户点了才 502。
 */
export default async function ChatPage({
  searchParams,
}: {
  searchParams?: { drawingId?: string; cardId?: string };
}) {
  const role = currentRole();
  if (!can(role, 'viewCardDetail')) redirect('/');

  const models = listModels().map(({ resolveModel, ...rest }) => rest);
  const defaultModel = models.find((m) => m.configured)?.id ?? models[0]?.id ?? 'deepseek-chat';

  return (
    <ChatClient
      roleLabel={ROLE_LABEL[role]}
      models={models}
      skills={SKILLS.map((s) => ({
        id: s.id,
        name: s.name,
        icon: s.icon,
        desc: s.desc,
        examples: s.examples,
      }))}
      defaultModel={defaultModel}
      defaultSkill="general"
      context={{
        drawingId: searchParams?.drawingId,
        cardId: searchParams?.cardId,
      }}
    />
  );
}

import ChatSection from '@/components/sections/ChatSection';

export const dynamic = 'force-dynamic';

/** 旧入口保留：/chat 内容已并入单页工作台的「问答」分区。 */
export default function ChatPage({
  searchParams,
}: {
  searchParams?: { drawingId?: string; cardId?: string };
}) {
  return <ChatSection searchParams={searchParams} />;
}

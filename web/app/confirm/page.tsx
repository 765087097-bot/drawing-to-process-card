import ConfirmSection from '@/components/sections/ConfirmSection';

export const dynamic = 'force-dynamic';

/** 旧入口保留：/confirm 仍然可用，只是内容已并入单页工作台的「待确认」分区。 */
export default function ConfirmPage({
  searchParams,
}: {
  searchParams?: { page?: string };
}) {
  return <ConfirmSection params={{ cpage: searchParams?.page }} />;
}

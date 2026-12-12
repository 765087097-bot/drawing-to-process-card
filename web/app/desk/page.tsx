import DeskSection from '@/components/sections/DeskSection';

export const dynamic = 'force-dynamic';

/** 旧入口保留：/desk 内容已并入单页工作台的「总控台」分区。 */
export default function DeskPage() {
  return <DeskSection />;
}

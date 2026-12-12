import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

/** 旧入口保留：/corrections 的内容已并入单页工作台，这里直接落到台面对应分区，避免两套页面各自为政。 */
export default function Page() {
  redirect('/#corrections');
}

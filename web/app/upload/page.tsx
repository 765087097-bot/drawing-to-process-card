import type { Metadata } from 'next';
import UploadSection from '@/components/sections/UploadSection';

export const metadata: Metadata = { title: '上传图纸' };

/** 旧入口保留：/upload 内容已并入单页工作台的「上传」分区。 */
export default function UploadPage() {
  return <UploadSection />;
}

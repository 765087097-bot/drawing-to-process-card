import UploadDropzone from '@/components/UploadDropzone';
import { uploadEnabled } from '@/lib/env';

export const metadata = { title: '上传图纸' };

const STEPS = ['上传入库', 'OCR 识别', '字段核对', '生成工序卡', '签审锁定'];

export default function UploadPage() {
  if (!uploadEnabled()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold tracking-tight">上传图纸</h1>
        <div className="card border-amber-200 bg-amber-50/50">
          <div className="card-body text-sm">
            <p className="font-medium text-warn">演示版未开放上传与识别</p>
            <p className="mt-2 text-slate-700">
              本公网版本仅用于查看已入库图纸、核对与签审工序卡、导出结果。OCR 与 AI
              抽取依赖独立的识别服务，公网实例尚未接入。如需上传新图纸，请使用已配置 OCR 地址的实例，或在本地开发环境操作。
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">上传客户图纸</h1>
        <p className="mt-1 text-sm text-muted">
          上传后先入库，识别在下一步触发；识别结果全部带图面坐标证据与置信度，缺值一律留空，不猜。
        </p>
      </div>

      <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-xs">
        {STEPS.map((s, i) => (
          <li key={s} className="flex items-center gap-2">
            <span
              className={`grid h-6 w-6 place-items-center rounded-full text-[11px] font-semibold ${
                i === 0 ? 'bg-brand text-white' : 'border border-line bg-white text-slate-400'
              }`}
            >
              {i + 1}
            </span>
            <span className={i === 0 ? 'font-medium text-ink' : 'text-slate-500'}>{s}</span>
            {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-line" aria-hidden />}
          </li>
        ))}
      </ol>

      <UploadDropzone />

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ['文件与解析解耦', '解析要跑几十秒，失败可重试，不用重新上传。'],
          ['入库即算指纹', '同一文件重复上传直接复用记录，不产生孤儿对象。'],
          ['原件永久保留', '任何时候都能回溯「这条结论是从哪张图来的」。'],
        ].map(([t, d]) => (
          <div key={t} className="card px-4 py-3">
            <p className="text-sm font-medium">{t}</p>
            <p className="mt-1 text-xs leading-relaxed text-muted">{d}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

import { opt, num, thresholds } from '@/lib/env';
import { MAX_DIMENSIONS } from '@/lib/ai/fields';
import { doubaoBase, doubaoVisionModel } from '@/lib/ai/doubao';

/**
 * 「参数与口径」唯一来源。
 *
 * 为什么要单列一张表：案例里（门店哨兵 / 寰址）都有一块「当前生效值」——
 * 业务同学看得见现在用的是什么数，改要申请、要写原因。
 * 我们之前这些数散在 .env 和代码常量里，页面看不到，更谈不上申请与留痕。
 *
 * 这里只做「读」；改由 /api/desk/param-requests 生成申请单，不直接改环境变量
 * （改 env 必须重启进程，且会让当次评测不可复现）。
 */

export type ParamItem = {
  key: string;
  label: string;
  value: string;
  scope: '抽取' | '核对' | '出卡' | '评测';
  source: string;
  note: string;
};

function onOff(v: string): string {
  return v === 'disabled' || v === 'off' ? '关闭' : v === 'enabled' ? '开启' : v || '—';
}

export function deskParams(): ParamItem[] {
  const auto = thresholds.auto;
  const yellow = thresholds.yellow;
  const thinking = (opt('ARK_THINKING', 'disabled') || 'disabled').toLowerCase();

  return [
    {
      key: 'CONF_AUTO',
      label: '自动通过线',
      value: auto.toFixed(2),
      scope: '核对',
      source: '.env.local · CONF_AUTO',
      note: '置信度 ≥ 它才算「可直接采纳」；低于它一律要人看一眼',
    },
    {
      key: 'CONF_YELLOW',
      label: '黄灯线',
      value: yellow.toFixed(2),
      scope: '核对',
      source: '.env.local · CONF_YELLOW',
      note: '0.7~0.9 之间标黄：不是错，但需要重点核对',
    },
    {
      key: 'MAX_DIMENSIONS',
      label: '尺寸抽取上限',
      value: `${MAX_DIMENSIONS} 条`,
      scope: '抽取',
      source: 'lib/ai/fields.ts',
      note: '一张图最多收多少条尺寸公差；超了截断，防止小图刷出上百条噪声',
    },
    {
      key: 'SEAL_RULE',
      label: '密封面判定',
      value: '图上写了才填',
      scope: '抽取',
      source: 'lib/ai/doubao-extract.ts · prompt 第 5 条',
      note: 'RF/FF 只认图面文字；靠凸台几何猜的，置信度 ≤ 0.6 交人工',
    },
    {
      key: 'ARK_VISION_MODEL',
      label: '视觉模型',
      value: doubaoVisionModel(),
      scope: '抽取',
      source: '.env.local · ARK_VISION_MODEL',
      note: `接口 ${doubaoBase()}`,
    },
    {
      key: 'ARK_THINKING',
      label: '深度思考',
      value: onOff(thinking),
      scope: '抽取',
      source: '.env.local · ARK_THINKING',
      note: '2.x 系列默认会思考、思维链按输出计费；抽取任务关掉更省且不掉分',
    },
    {
      key: 'DOUBAO_TIMEOUT_MS',
      label: '视觉超时',
      value: `${Math.round(num('DOUBAO_TIMEOUT_MS', 90000) / 1000)} 秒`,
      scope: '抽取',
      source: '.env.local · DOUBAO_TIMEOUT_MS',
      note: '大图解析慢；超时会明确报超时，不会静默降级到别的模型',
    },
    {
      key: 'SIMILAR_RECALL_MIN',
      label: '参考卡召回线',
      value: thresholds.similarRecallMin.toFixed(2),
      scope: '出卡',
      source: '.env.local · SIMILAR_RECALL_MIN',
      note: '低于它不进候选；0.75 会永远 0 命中，所以单独定召回线',
    },
  ];
}

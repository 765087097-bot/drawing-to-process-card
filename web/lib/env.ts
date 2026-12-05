/**
 * 环境变量集中读取。
 * 刻意不在模块顶层抛错——否则 `next build` 阶段就会失败。
 * 只在真正调用能力（上传、AI）时才校验，报错信息直接告诉人怎么修。
 */
import { headers } from 'next/headers';
import { type Role, ROLE_LABEL, isRole } from '@/lib/auth/roles';

export function need(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) {
    throw new Error(
      `缺少环境变量 ${name}。请把 web/.env.example 复制为 web/.env.local，并按注释填写后重启 npm run dev。`
    );
  }
  return v.trim();
}

export function opt(name: string, fallback = ''): string {
  return (process.env[name] ?? fallback).trim();
}

export function num(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 业务阈值：全站唯一来源，避免前后端各写一份数字 */
export const thresholds = {
  get auto() {
    return num('CONF_AUTO', 0.9);
  },
  get yellow() {
    return num('CONF_YELLOW', 0.7);
  },
  get similarTopN() {
    return Math.round(num('SIMILAR_CARDS_TOPN', 3));
  },
  /**
   * 参考召回线：低于它就完全不进候选。
   * 为什么不是 0.75：0.75 是按“同族高相似”定的，实测跨图号族的历史卡
   * （零件类型、材料不同但工艺路线接近）cosine 只有 0.44–0.57；
   * 用 0.75 会导致永远 0 命中，反而让“参考历史卡”这个功能形同虚设。
   * 改由 tiers 分档：高>=0.75 / 中>=0.70 / 低>=召回线（仅参考工序顺序）。
   */
  get similarRecallMin() {
    return num('SIMILAR_RECALL_MIN', 0.45);
  },
  /** 中相似线：达到它才进 prompt 的参考区；此档只允许参考工序顺序与设备类型，参数不得照抄 */
  get similarMid() {
    return num('SIMILAR_MID_SIMILARITY', 0.70);
  },
  /** 高相似线：同族/近同族的强参考 */
  get similarMin() {
    return num('SIMILAR_MIN_SIMILARITY', 0.75);
  },
};

/**
 * 演示期用户：优先取门禁中间件写入的登录人，其次回退 DEMO_USER。
 * 说明：这不是正式账号体系——身份由 Basic Auth 的用户名决定，只用于演示时
 * 让签审记录能区分销售/工艺/审核/批准；接入 Supabase Auth 后改由会话取。
 */
const DEMO_NAMES: Record<string, string> = {
  sales: '销售-李',
  engineer: '工艺-王',
  reviewer: '审核-赵',
  approver: '批准-陈',
  guest: '访客',
};

export function currentUser(): string {
  try {
    const raw = headers().get('x-demo-user');
    if (raw) {
      // 飞书登录人可能带中文名，HTTP 头只能放 Latin-1，
      // 所以中间件统一 encodeURIComponent 写入，这里负责还原。
      let u = raw;
      try {
        u = decodeURIComponent(raw);
      } catch {
        /* 没编码过的值直接用 */
      }
      return DEMO_NAMES[u] ?? u;
    }
  } catch {
    // 非请求上下文（构建、脚本）走下面的回退
  }
  return opt('DEMO_USER', 'pe01');
}

/**
 * 当前登录人的角色（由 middleware 校验会话后写入 x-demo-role）。
 * 页面用它决定显示哪些入口；接口用它做动作级校验。
 * 非 password/lark 模式（demo/Basic Auth）下没有角色，统一按 engineer 处理，
 * 以保持旧演示链路可用——正式环境只会跑 password 或 lark。
 */
export function currentRole(): Role {
  try {
    const raw = headers().get('x-demo-role');
    if (raw && isRole(raw)) return raw;
  } catch {
    // 非请求上下文
  }
  return 'engineer';
}

export function currentRoleLabel(): string {
  return ROLE_LABEL[currentRole()];
}

/**
 * 公网演示版是否开放上传与识别。
 * false 时：前端隐藏上传入口，/api/upload 与 /api/drawings/[id]/parse 返回 503，
 * 只保留查看、核对、签审、导出。OCR 是本地常驻 Python 服务，云端跑不起来，
 * 所以公网版默认关掉这两步。本地开发不设该变量即视为 true。
 */
export function uploadEnabled(): boolean {
  return opt('ENABLE_UPLOAD', 'true').toLowerCase() !== 'false';
}

/**
 * 访问口令（Basic Auth 密码）。为空则不启用门禁，本地开发默认放开；
 * 公网部署必须在环境变量里设置，避免任何人拿到链接就能读写数据库。
 */
export function accessPassword(): string {
  return opt('ACCESS_PASSWORD', '');
}

/**
 * 私有桶签名地址的有效期（秒），默认 8 小时。
 * 为什么不做永久公开链接：图纸是客户资产，公开 URL 一旦外泄无法撤回，
 * 且公共桶无法按文件撤销授权；签名链接每次打开页面都会重新生成，正常使用无感。
 */
export function signedUrlTtl(): number {
  return Math.round(num('SIGNED_URL_TTL', 28800));
}

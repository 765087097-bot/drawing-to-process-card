/**
 * 账号密码模式的账号表。
 *
 * 为什么不建 users 表：这个系统只有 4 个固定岗位（销售 / 工艺 / 审核 / 主管），
 * 人数少、变动少，放在环境变量里可以做到「密码不进代码、不进数据库、不进前端包」，
 * 二进制包里也搜不到明文；改密码只改环境变量再部署，不需要动 SQL。
 * 真要按人开账号、带审计和停用，再迁到 db/006 的 RBAC 表。
 *
 * ACCOUNTS 格式（逗号分隔多组）：
 *   id:password:显示名:角色
 * 例如：sales:Sls-2026#73:销售员:sales
 * 角色缺省时按 id 前缀兜底（见 lib/auth/roles.ts 的 roleFromId）。
 * 显示名会写进 x-demo-user，签审记录里看到的「谁确认的」就是它。
 */

import { type Role, isRole, roleFromId } from './roles';

export interface Account {
  id: string;
  password: string;
  name: string;
  role: Role;
}

export function accounts(): Account[] {
  const raw = (process.env.ACCOUNTS ?? '').trim();
  const out: Account[] = [];
  for (const item of raw.split(',')) {
    const parts = item.split(':');
    if (parts.length < 2) continue;
    const id = parts[0].trim();
    const password = parts[1].trim();
    const name = (parts[2] ?? parts[0]).trim() || id;
    const roleRaw = (parts[3] ?? '').trim().toLowerCase();
    const role: Role = isRole(roleRaw) ? roleRaw : roleFromId(id);
    if (id && password) out.push({ id, password, name, role });
  }
  return out;
}

/**
 * 定长比较：避免按字符逐个提前返回导致口令可被计时逐位猜出。
 * 只比较长度相同的前缀也照样走完全程。
 */
export function safeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < len; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** 校验账号密码；成功返回账号对象（含显示名），失败返回 null。 */
export function verifyAccount(id: string, password: string): Account | null {
  const list = accounts();
  for (const a of list) {
    if (a.id === id && safeEqual(a.password, password)) return a;
  }
  return null;
}

export function isConfigured(): boolean {
  return accounts().length > 0;
}

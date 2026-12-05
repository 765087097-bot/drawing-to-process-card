import { promises as fs } from 'fs';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * 整图重抽 = 「清空这张图的字段 + 写入新字段」.
 *
 * 原先直接 delete 再 insert 有两个坑：
 *   1. insert 失败（列不匹配/超长/网络抖）时，旧字段已经被删掉，图变成空表；
 *   2. 两步之间别的请求能读到"半张图"。
 *
 * 现在的次序：
 *   1. 优先走数据库函数 replace_drawing_fields(jsonb) —— 单事务，失败自动回滚；
 *   2. 函数还没建（db/010 未执行）时退化为「先备份→删→插→失败回灌」，
 *      备份同时落盘到 web/data/extract_backups/，即使回灌也失败，人工还能捞回来。
 *
 * 返回 mode 让调用方能在响应里说清这次是怎么写的，方便排查。
 */

export type FieldRowPayload = Record<string, unknown> & { field_key?: string };

export interface ReplaceResult {
  mode: 'rpc' | 'compensate';
  written: number;
  /** 备份文件的相对路径（仅 compensate 模式有） */
  backup?: string;
  /** 函数不存在、走了补偿路径时的提示 */
  note?: string;
}

function looksLikeMissingFunction(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const code = String(err.code ?? '');
  const msg = String(err.message ?? '');
  // PGRST202: PostgREST 找不到函数；42883: PostgreSQL undefined_function
  return code === 'PGRST202' || code === '42883' || /could not find the function|does not exist/i.test(msg);
}

export async function replaceDrawingFields(
  db: SupabaseClient,
  drawingId: string,
  rows: FieldRowPayload[]
): Promise<ReplaceResult> {
  const payload = rows.map((r) => ({ ...r, drawing_id: drawingId }));

  const { data: rpcData, error: rpcErr } = await db.rpc('replace_drawing_fields', {
    p_drawing_id: drawingId,
    p_rows: payload,
  });

  if (!rpcErr) {
    const written = typeof rpcData === 'number' ? rpcData : payload.length;
    return { mode: 'rpc', written };
  }
  if (!looksLikeMissingFunction(rpcErr)) {
    throw new Error(`写入字段失败（事务已回滚，旧数据未动）：${rpcErr.message}`);
  }

  // ---- 退化路径：备份 → 删 → 插 → 失败回灌 ----
  const { data: oldRows, error: readErr } = await db
    .from('drawing_fields')
    .select('*')
    .eq('drawing_id', drawingId);
  if (readErr) throw new Error(`读取旧字段失败，未做任何修改：${readErr.message}`);

  const backupDir = path.join(process.cwd(), 'data', 'extract_backups');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupName = `${drawingId}-${stamp}.json`;
  let backupPath: string | undefined;
  try {
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, backupName), JSON.stringify(oldRows ?? [], null, 2), 'utf8');
    backupPath = `data/extract_backups/${backupName}`;
  } catch (e) {
    // 备份写不了（例如 Vercel 只读盘）就先继续，但把情况带回去
    console.warn(`[replace-fields] 备份落盘失败：${(e as Error).message}`);
  }

  const { error: delErr } = await db.from('drawing_fields').delete().eq('drawing_id', drawingId);
  if (delErr) throw new Error(`清理旧字段失败（未写入新值）：${delErr.message}`);

  const { error: insErr } = payload.length ? await db.from('drawing_fields').insert(payload) : { error: null };
  if (!insErr) {
    return {
      mode: 'compensate',
      written: payload.length,
      backup: backupPath,
      note: '数据库函数 replace_drawing_fields 不存在，已用备份+补偿方式写入；建议执行 db/010_replace_drawing_fields.sql',
    };
  }

  // 写入失败：把旧数据灌回去，避免图变空表
  const restore = (oldRows ?? []).map((r) => {
    const { id: _id, route: _route, ...rest } = r as Record<string, unknown>;
    return rest;
  });
  let restored = 0;
  if (restore.length) {
    const { error: reErr } = await db.from('drawing_fields').insert(restore);
    if (reErr) {
      throw new Error(
        `写入失败且回灌也失败：写入=${insErr.message}；回灌=${reErr.message}。旧数据备份：${backupPath ?? '未落盘'}`
      );
    }
    restored = restore.length;
  }
  throw new Error(`写入字段失败：${insErr.message}。已回灌旧字段 ${restored} 条，备份：${backupPath ?? '未落盘'}`);
}

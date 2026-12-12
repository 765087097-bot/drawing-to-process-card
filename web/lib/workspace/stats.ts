import { cache } from 'react';
import { supabaseAdmin } from '@/lib/supabase/server';

/**
 * 工作台顶栏与右栏要的几个数。
 *
 * 一次查询组好、用 React cache 在同一请求里复用（右栏、左栏角标都读它），
 * 避免「图纸区算一遍、右栏再算一遍」出现两个不同口径的数字。
 */
export type WorkspaceStats = {
  total: number;
  todo: number;
  review: number;
  done: number;
  pendingSteps: number;
  pendingFields: number;
  pending: number;
  error?: string;
};

export const getWorkspaceStats = cache(async (): Promise<WorkspaceStats> => {
  const db = supabaseAdmin();

  const head = (statuses: string[] | null) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q: any = db.from('drawings').select('id', { count: 'exact', head: true });
    if (statuses) q = q.in('status', statuses);
    return q;
  };

  try {
    const [all, todo, review, done, steps, fields] = await Promise.all([
      head(null),
      head(['uploaded', 'failed']),
      head(['parsed', 'reviewing', 'reviewed']),
      head(['card_generated', 'confirmed']),
      db.from('process_steps').select('id', { count: 'exact', head: true }).eq('step_status', 'draft'),
      db.from('drawing_fields').select('id', { count: 'exact', head: true }).eq('review_status', 'pending'),
    ]);

    const pendingSteps = steps.count ?? 0;
    const pendingFields = fields.count ?? 0;

    return {
      total: all.count ?? 0,
      todo: todo.count ?? 0,
      review: review.count ?? 0,
      done: done.count ?? 0,
      pendingSteps,
      pendingFields,
      pending: pendingSteps + pendingFields,
    };
  } catch (e) {
    return {
      total: 0,
      todo: 0,
      review: 0,
      done: 0,
      pendingSteps: 0,
      pendingFields: 0,
      pending: 0,
      error: (e as Error).message,
    };
  }
});

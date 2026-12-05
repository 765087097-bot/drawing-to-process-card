'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * 三级签审面板：工艺员提交 → 审核通过 → 主管批准并锁定。
 * 驳回必须写理由；锁定后只能通过“改版”新建版本，旧版永远保留。
 *
 * 注意：演示期没有接入 SSO，签字人取输入框（默认 DEMO_USER）。
 * 服务端只校验角色/动作/轮次和“提交人≠审核人≠批准人”，不校验真实身份。
 */

interface Signoff {
  id: string;
  role: string;
  actor: string;
  action: string;
  comment: string | null;
  created_at: string;
}

const ROLE: Record<string, string> = { author: '工艺员', reviewer: '审核', approver: '主管' };
const ACTION: Record<string, string> = {
  submit: '提交',
  approve: '通过',
  reject: '驳回',
  revoke: '撤回',
};

export default function SignoffPanel({
  cardId,
  cardNo,
  cardVersion,
  status,
  actorDefault,
  signoffs,
  blockedCount,
  totalSteps,
  unconfirmedSteps,
  unackedSkips,
  lockHash,
  lockedAt,
  confirmedBy,
  supersedes,
  changeReason,
}: {
  cardId: string;
  cardNo: string;
  cardVersion: number;
  status: string;
  actorDefault: string;
  signoffs: Signoff[];
  blockedCount: number;
  totalSteps: number;
  unconfirmedSteps: number;
  unackedSkips: number;
  lockHash: string | null;
  lockedAt: string | null;
  confirmedBy: string | null;
  supersedes: { card_no: string; card_version: number } | null;
  changeReason: string | null;
}) {
  const router = useRouter();
  const [actor, setActor] = useState(actorDefault);
  const [comment, setComment] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submitted = ['pending_review', 'pending_approve', 'locked', 'exported'].includes(status);
  const reviewed = ['pending_approve', 'locked', 'exported'].includes(status);
  const locked = ['locked', 'exported'].includes(status);
  const canSubmit = ['draft', 'generated', 'editing', 'rejected'].includes(status);
  const canReview = status === 'pending_review';
  const canApprove = status === 'pending_approve';
  const canRevise = locked;

  async function act(role: 'author' | 'reviewer' | 'approver', action: 'submit' | 'approve' | 'reject') {
    setBusy(`${role}-${action}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/cards/${cardId}/signoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, action, actor, comment }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.hint ? `${j.message}（${j.hint}）` : j.message);
      setComment('');
      setNotice(`${ROLE[role]}${ACTION[action]}成功`);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function revise() {
    setBusy('revise');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/cards/${cardId}/revise`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, actor }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.hint ? `${j.message}（${j.hint}）` : j.message);
      setReason('');
      setNotice(`已新建 v${j.cardVersion}，请继续编辑并重新签审`);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function exportCsv() {
    setBusy('export');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/cards/${cardId}/export?format=csv`);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.message ?? `导出失败（HTTP ${res.status}）`);
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = `${cardNo}-v${cardVersion}.csv`;
      a.click();
      URL.revokeObjectURL(href);
      setNotice('已导出 CSV（带锁定哈希校验），卡片状态更新为已导出');
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function exportXlsx() {
    setBusy('export-xlsx');
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/cards/${cardId}/export?format=xlsx`);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.message ?? `导出失败（HTTP ${res.status}）`);
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = `${cardNo}-v${cardVersion}.xlsx`;
      a.click();
      URL.revokeObjectURL(href);
      setNotice('已导出 Excel（.xlsx，带锁定哈希校验），卡片状态更新为已导出');
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const submitBlocked =
    blockedCount > 0 || unconfirmedSteps > 0 || unackedSkips > 0 || totalSteps === 0
      ? blockedCount > 0
        ? `有 ${blockedCount} 项规则阻断，先按提示补齐`
        : unconfirmedSteps > 0
          ? `还有 ${unconfirmedSteps}/${totalSteps} 道工序未确认`
          : unackedSkips > 0
            ? `还有 ${unackedSkips} 项“无法判定”未人工确认（在上方规则面板确认）`
            : '没有工序'
      : null;

  return (
    <div className="rounded-lg border border-line bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">三级签审</h2>
        <div className="flex flex-wrap items-center gap-1 text-xs">
          {[
            { label: '工艺员提交', done: submitted, active: canSubmit },
            { label: '审核', done: reviewed, active: canReview },
            { label: '主管批准/锁定', done: locked, active: canApprove },
          ].map((s, i) => (
            <span
              key={s.label}
              className={`tag ${
                s.done
                  ? 'bg-emerald-50 text-emerald-700'
                  : s.active
                    ? 'bg-blue-50 text-blue-700'
                    : 'bg-slate-100 text-slate-500'
              }`}
            >
              {i + 1}. {s.label}
              {s.done ? ' ✓' : ''}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-[180px_1fr] sm:items-start">
        <label className="text-xs text-slate-600">
          签字人（演示期手填）
          <input
            value={actor}
            onChange={(e) => setActor(e.target.value)}
            className="mt-1 w-full rounded border border-line px-2 py-1 text-sm"
            placeholder="工号/姓名"
          />
        </label>
        <label className="text-xs text-slate-600">
          意见 / 驳回理由（驳回必填）
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={2}
            className="mt-1 w-full rounded border border-line px-2 py-1 text-sm"
            placeholder="通过可不填；驳回必须写清原因"
          />
        </label>
      </div>

      {error && (
        <p className="mt-2 rounded border border-rose-200 bg-rose-50 px-2 py-1.5 text-xs text-rose-800">
          {error}
        </p>
      )}
      {notice && (
        <p className="mt-2 rounded border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-xs text-emerald-800">
          {notice}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {canSubmit && (
          <>
            <button
              onClick={() => act('author', 'submit')}
              disabled={!!submitBlocked || busy !== null}
              className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {busy === 'author-submit' ? '提交中…' : '提交审核'}
            </button>
            {submitBlocked && <span className="text-xs text-rose-700">{submitBlocked}</span>}
          </>
        )}

        {canReview && (
          <>
            <button
              onClick={() => act('reviewer', 'approve')}
              disabled={busy !== null}
              className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {busy === 'reviewer-approve' ? '处理中…' : '审核通过'}
            </button>
            <button
              onClick={() => act('reviewer', 'reject')}
              disabled={busy !== null}
              className="rounded border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-700 disabled:opacity-50"
            >
              驳回
            </button>
            <span className="text-xs text-slate-500">审核人不能与提交人相同</span>
          </>
        )}

        {canApprove && (
          <>
            <button
              onClick={() => act('approver', 'approve')}
              disabled={busy !== null}
              className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {busy === 'approver-approve' ? '处理中…' : '批准并锁定'}
            </button>
            <button
              onClick={() => act('approver', 'reject')}
              disabled={busy !== null}
              className="rounded border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-700 disabled:opacity-50"
            >
              驳回
            </button>
            <span className="text-xs text-slate-500">批准人不能与审核人相同</span>
          </>
        )}

        {locked && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-600">
              已锁定 {lockedAt ? new Date(lockedAt).toLocaleString('zh-CN') : ''}
              {confirmedBy ? ` · 批准人 ${confirmedBy}` : ''}
              {lockHash ? ` · 内容哈希 ${lockHash.slice(0, 16)}…` : ''}
            </span>
            <button
              onClick={exportXlsx}
              disabled={busy !== null}
              className="rounded bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {busy === 'export-xlsx' ? '导出中…' : '导出 Excel'}
            </button>
            <button
              onClick={exportCsv}
              disabled={busy !== null}
              className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {busy === 'export' ? '导出中…' : '导出 CSV'}
            </button>
            <a
              href={`/cards/${cardId}/print`}
              target="_blank"
              rel="noreferrer"
              className="rounded border border-line px-3 py-1.5 text-xs font-medium hover:bg-slate-50"
            >
              打印 / 另存 PDF
            </a>
          </div>
        )}
      </div>

      {supersedes && (
        <p className="mt-2 rounded bg-slate-50 px-2 py-1.5 text-xs text-slate-600">
          本版替代 {supersedes.card_no} v{supersedes.card_version}
          {changeReason ? `；改版原因：${changeReason}` : ''}
        </p>
      )}

      {canRevise && (
        <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-3">
          <p className="text-xs font-medium text-amber-900">
            已锁定的卡不能直接修改。需要变更时新建下一版，旧版继续保留并保持锁定。
          </p>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="flex-1 rounded border border-line px-2 py-1 text-sm"
              placeholder="改版原因（至少 5 个字，审计用）"
            />
            <button
              onClick={revise}
              disabled={busy !== null || reason.trim().length < 5}
              className="rounded bg-amber-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {busy === 'revise' ? '新建中…' : '发起改版'}
            </button>
          </div>
        </div>
      )}

      <div className="mt-3">
        <p className="text-xs font-medium text-slate-500">签审流水</p>
        {signoffs.length === 0 ? (
          <p className="mt-1 text-xs text-slate-400">还没有签审记录</p>
        ) : (
          <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
            {signoffs.map((s) => (
              <li key={s.id} className="flex flex-wrap gap-2 border-t border-line py-1 text-xs">
                <span className="font-medium text-slate-700">{ROLE[s.role] ?? s.role}</span>
                <span className={s.action === 'reject' ? 'text-rose-700' : 'text-slate-600'}>
                  {ACTION[s.action] ?? s.action}
                </span>
                <span className="text-slate-500">{s.actor}</span>
                <span className="text-slate-400">{new Date(s.created_at).toLocaleString('zh-CN')}</span>
                {s.comment && <span className="w-full text-slate-600">“{s.comment}”</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

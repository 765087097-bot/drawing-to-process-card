'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * 四级签审面板（D2 口径）：工艺员提交 → 文控 → 工艺 → 质量 → 主管批准并锁定。
 *
 * 驳回必须写理由；锁定后只能通过“改版”新建版本，旧版永远保留。
 * 每个关卡只对具备对应权限的登录角色显示操作按钮，服务端仍会二次校验
 * （接口按 STAGES 表里的 perm 查权限矩阵，页面隐藏只是少一次 403）。
 */

interface Signoff {
  id: string;
  role: string;
  actor: string;
  action: string;
  comment: string | null;
  created_at: string;
}

/** 关卡顺序与库里 signoff_stage() 一致；status 是该关处理的状态 */
const STAGES = [
  { no: 1, role: 'doc_control', status: 'pending_doc', label: '文控', hint: '图纸号 / 版本 / 材料口径对得上客户图', perm: 'docControl' },
  { no: 2, role: 'reviewer', status: 'pending_review', label: '工艺', hint: '工序、设备、参数、工时是否可执行', perm: 'reviewCard' },
  { no: 3, role: 'quality', status: 'pending_quality', label: '质量', hint: '关键特性、检验项与检验方式是否覆盖', perm: 'qualityReview' },
  { no: 4, role: 'approver', status: 'pending_approve', label: '主管', hint: '批准即锁定，锁定后只能改版', perm: 'approveLock' },
] as const;

const ROLE: Record<string, string> = {
  author: '工艺员提交',
  doc_control: '文控',
  reviewer: '工艺',
  quality: '质量',
  approver: '主管',
};
const ACTION: Record<string, string> = {
  submit: '提交',
  approve: '通过',
  reject: '驳回',
  revoke: '撤回',
};

const PERM_LABEL: Record<string, string> = {
  docControl: '文控',
  reviewCard: '工艺复核 / 工艺员',
  qualityReview: '质量工程师',
  approveLock: '主管',
};

type Perms = Record<string, boolean>;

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
  perms,
  scheme = 'four_level',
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
  /** 当前登录角色的权限键（由页面从 roles.ts 取），用于显示属于本人的那一关 */
  perms: Perms;
  /** 签审方案：three_level=011 之前的历史卡（工艺→主管），four_level=现行四级 */
  scheme?: 'three_level' | 'four_level';
}) {
  const router = useRouter();
  const [actor, setActor] = useState(actorDefault);
  const [comment, setComment] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const editableStatus = ['draft', 'generated', 'editing', 'rejected'];
  const locked = ['locked', 'exported'].includes(status);
  const canSubmit = editableStatus.includes(status) && !!perms.submit;
  // 历史三级卡只走了工艺与主管：给它画四关，等于把没走过的关卡当成走过
  const shownStages =
    scheme === 'three_level'
      ? STAGES.filter((s) => s.role === 'reviewer' || s.role === 'approver')
      : STAGES;
  // 当前待办的关：status 命中哪一关，就是哪一关要处理
  const current = shownStages.find((s) => s.status === status) ?? null;
  const canActHere = !!current && !!perms[current.perm];
  const doneUpTo = shownStages.filter((s) => signoffs.some((x) => x.role === s.role && x.action === 'approve'));

  async function act(role: string, action: 'submit' | 'approve' | 'reject') {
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
      setNotice(`${ROLE[role] ?? role}${ACTION[action] ?? action}成功`);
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
        <h2 className="text-base font-semibold">
          {scheme === 'three_level' ? '工艺签审（历史三级卡）' : '四级签审'}
        </h2>
        <div className="flex flex-wrap items-center gap-1 text-xs">
          {[
            { label: '工艺员提交', done: signoffs.some((s) => s.role === 'author' && s.action === 'submit'), active: editableStatus.includes(status) },
            ...shownStages.map((s) => ({
              label: s.label,
              done: doneUpTo.some((d) => d.role === s.role),
              active: s.status === status,
            })),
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

      {current && !locked && (
        <p className="mt-2 rounded bg-slate-50 px-2 py-1.5 text-xs text-slate-600">
          当前停在第 {current.no} 关「{current.label}」：{current.hint}。
          {canActHere
            ? ' 你的岗位可以处理这一关。'
            : ` 需要「${PERM_LABEL[current.perm]}」岗位账号登录才能签这一关。`}
        </p>
      )}

      <div className="mt-3 grid gap-2 sm:grid-cols-[180px_1fr] sm:items-start">
        <label className="text-xs text-slate-600">
          签字人（取登录身份，此处仅显示）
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
              {busy === 'author-submit' ? '提交中…' : '提交（进入文控关）'}
            </button>
            {submitBlocked && <span className="text-xs text-rose-700">{submitBlocked}</span>}
          </>
        )}

        {current && canActHere && (
          <>
            <button
              onClick={() => act(current.role, 'approve')}
              disabled={busy !== null}
              className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {busy === `${current.role}-approve`
                ? '处理中…'
                : current.role === 'approver'
                  ? '批准并锁定'
                  : `${current.label}通过`}
            </button>
            <button
              onClick={() => act(current.role, 'reject')}
              disabled={busy !== null}
              className="rounded border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-700 disabled:opacity-50"
            >
              驳回
            </button>
            <span className="text-xs text-slate-500">同一张卡同一轮次，一个人只能签一关</span>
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

      {locked && (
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

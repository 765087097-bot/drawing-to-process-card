'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 问答工作台
 *
 * 三栏不是装饰，对应三件事：
 *   左栏 = 账（我昨天问过什么、哪个项目下），
 *   顶栏 = 换工作姿态（模型 / 技能 / 项目），
 *   右栏 = 当前这轮对话（结论 / 证据 / 限制 + 工具轨迹）。
 *
 * 所有写操作（改名、换项目、删会话）都调后端接口，不在前端假装成功——
 * 刷新页面后必须还在，否则历史就是假的。
 */

interface ModelSpec {
  id: string;
  label: string;
  provider: string;
  note: string;
  speed: string;
  priceIn: number;
  priceOut: number;
  configured: boolean;
  reason?: string;
}

interface SkillSpec {
  id: string;
  name: string;
  icon: string;
  desc: string;
  examples: string[];
}

interface Conv {
  id: string;
  title: string;
  project: string;
  model: string;
  skill: string;
  message_count: number;
  updated_at: string;
  archived?: boolean;
  actor?: string | null;
}

interface Msg {
  seq?: number;
  role: 'user' | 'assistant';
  text: string;
  evidence?: string[];
  limitations?: string[];
  toolCalls?: { name: string; args: Record<string, unknown>; evidence: string }[];
  traceId?: string;
  latencyMs?: number;
  model?: string;
  costUsd?: number;
  status?: string;
}

const PROJECT_KEY = 'chat.project';

export default function ChatClient({
  roleLabel,
  models,
  skills,
  context,
  defaultModel,
  defaultSkill,
}: {
  roleLabel: string;
  models: ModelSpec[];
  skills: SkillSpec[];
  context?: { drawingId?: string; cardId?: string };
  defaultModel: string;
  defaultSkill: string;
}) {
  const [convs, setConvs] = useState<Conv[]>([]);
  const [projects, setProjects] = useState<string[]>(['默认项目']);
  const [project, setProject] = useState('默认项目');
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [model, setModel] = useState(defaultModel);
  const [skill, setSkill] = useState(defaultSkill);
  const [loadingConv, setLoadingConv] = useState(false);
  const [newProject, setNewProject] = useState('');
  const [showNewProject, setShowNewProject] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const modelWrapRef = useRef<HTMLDivElement>(null);

  const activeSkill = skills.find((s) => s.id === skill) ?? skills[0];

  const loadConvs = useCallback(async (opts?: { q?: string; project?: string }) => {
    const p = new URLSearchParams();
    if (opts?.q) p.set('q', opts.q);
    if (opts?.project) p.set('project', opts.project);
    const r = await fetch(`/api/chat/conversations?${p.toString()}`, { cache: 'no-store' });
    const j = await r.json();
    if (!r.ok || !j.ok) {
      setError(j.message ?? '读取会话列表失败');
      return;
    }
    setConvs(j.conversations ?? []);
    setProjects(j.projects?.length ? j.projects : ['默认项目']);
  }, []);

  useEffect(() => {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem(PROJECT_KEY) : null;
    const p = saved && saved.trim() ? saved : '默认项目';
    setProject(p);
    setModel(defaultModel);
    void loadConvs({ project: p });
  }, [loadConvs, defaultModel]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [msgs, busy]);

  // 点面板外面 / 按 Esc 关掉模型菜单
  useEffect(() => {
    if (!modelOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modelWrapRef.current && !modelWrapRef.current.contains(e.target as Node)) setModelOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModelOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [modelOpen]);

  function switchProject(p: string) {
    setProject(p);
    window.localStorage.setItem(PROJECT_KEY, p);
    setCurrentId(null);
    setMsgs([]);
    void loadConvs({ project: p, q: query });
  }

  async function openConv(id: string) {
    setLoadingConv(true);
    setError(null);
    try {
      const r = await fetch(`/api/chat/conversations/${id}`, { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.message ?? '读取会话失败');
      setCurrentId(id);
      setModel(j.conversation.model ?? defaultModel);
      setSkill(j.conversation.skill ?? defaultSkill);
      if (j.conversation.project) {
        setProject(j.conversation.project);
        window.localStorage.setItem(PROJECT_KEY, j.conversation.project);
      }
      setMsgs(
        (j.messages ?? []).map((m: Record<string, unknown>) => ({
          seq: m.seq as number,
          role: m.role as 'user' | 'assistant',
          text: String(m.content ?? ''),
          evidence: (m.evidence as string[]) ?? [],
          limitations: (m.limitations as string[]) ?? [],
          toolCalls: (m.tool_calls as Msg['toolCalls']) ?? [],
          traceId: (m.trace_id as string) ?? undefined,
          latencyMs: (m.latency_ms as number) ?? undefined,
          model: (m.model as string) ?? undefined,
          costUsd: m.cost_usd === null ? undefined : Number(m.cost_usd),
          status: (m.status as string) ?? undefined,
        }))
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingConv(false);
    }
  }

  function newConv() {
    setCurrentId(null);
    setMsgs([]);
    setError(null);
    setInput('');
  }

  async function patchConv(id: string, patch: Record<string, unknown>) {
    const r = await fetch(`/api/chat/conversations/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) {
      setError(j.message ?? '修改失败');
      return false;
    }
    await loadConvs({ project, q: query });
    return true;
  }

  async function removeConv(id: string) {
    const r = await fetch(`/api/chat/conversations/${id}`, { method: 'DELETE' });
    if (!r.ok) {
      setError('删除失败');
      return;
    }
    if (id === currentId) newConv();
    await loadConvs({ project, q: query });
  }

  async function renameConv(c: Conv) {
    const t = window.prompt('会话改名', c.title);
    if (!t || t.trim() === c.title) return;
    await patchConv(c.id, { title: t.trim() });
  }

  async function changeModel(id: string) {
    setModel(id);
    if (currentId) await patchConv(currentId, { model: id });
  }

  async function changeSkill(id: string) {
    setSkill(id);
    if (currentId) await patchConv(currentId, { skill: id });
  }

  async function createProject() {
    const name = newProject.trim();
    if (!name) return;
    setNewProject('');
    setShowNewProject(false);
    setProject(name);
    window.localStorage.setItem(PROJECT_KEY, name);
    setCurrentId(null);
    setMsgs([]);
    await loadConvs({ project: name });
  }

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setError(null);
    setBusy(true);
    const next: Msg[] = [...msgs, { role: 'user', text: q }];
    setMsgs(next);
    setInput('');

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: currentId ?? undefined,
          messages: next.map((m) => ({ role: m.role, content: m.text })),
          model,
          skill,
          context,
        }),
      });
      const j = await res.json();
      const wasNew = !currentId;
      if (j.conversationId && wasNew) setCurrentId(j.conversationId);

      if (!res.ok || !j.ok) {
        const detail: string = j.message ?? `请求失败（HTTP ${res.status}）`;
        setMsgs((cur) => [
          ...cur,
          {
            role: 'assistant',
            text: `（这次没答上来）${detail}`,
            limitations: j.limitations ?? ['本次调用失败，详见 ai_logs'],
            traceId: j.traceId,
            status: 'error',
          },
        ]);
        setError(detail);
      } else {
        setMsgs((cur) => [
          ...cur,
          {
            role: 'assistant',
            text: j.answer,
            evidence: j.evidence ?? [],
            limitations: j.limitations ?? [],
            toolCalls: j.toolCalls ?? [],
            traceId: j.traceId,
            latencyMs: j.latencyMs,
            model: j.model,
            costUsd: j.usage?.costUsd,
          },
        ]);
      }
      if (wasNew) await loadConvs({ project, q: query });
    } catch (e) {
      setError((e as Error).message);
      setMsgs((cur) => [
        ...cur,
        { role: 'assistant', text: `（这次没答上来）${(e as Error).message}`, limitations: ['网络或服务异常'] },
      ]);
    } finally {
      setBusy(false);
    }
  }

  const modelSpec = models.find((m) => m.id === model);

  return (
    <div className="flex h-[calc(100vh-170px)] gap-3">
      {/* 左栏：项目 + 会话账 + 技能 */}
      <aside className="flex w-[248px] shrink-0 flex-col gap-2 rounded-xl border border-line bg-white p-2.5">
        <button
          type="button"
          onClick={newConv}
          className="rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white hover:opacity-90"
        >
          ＋ 新建对话
        </button>

        <div className="rounded-lg border border-line bg-slate-50 p-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-slate-500">项目</span>
            <button
              type="button"
              onClick={() => setShowNewProject((v) => !v)}
              className="text-[11px] text-brand hover:underline"
            >
              ＋ 新建
            </button>
          </div>
          {showNewProject && (
            <div className="mt-1 flex gap-1">
              <input
                value={newProject}
                onChange={(e) => setNewProject(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && createProject()}
                placeholder="项目名，如 FLG 试产"
                className="min-w-0 flex-1 rounded border border-line px-1.5 py-1 text-[11px]"
              />
              <button
                type="button"
                onClick={createProject}
                className="rounded bg-brand px-2 text-[11px] text-white"
              >
                建
              </button>
            </div>
          )}
          <div className="mt-1 flex flex-wrap gap-1">
            {projects.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => switchProject(p)}
                className={`rounded px-1.5 py-0.5 text-[11px] ${
                  p === project ? 'bg-brand text-white' : 'border border-line bg-white text-slate-600'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>

        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && loadConvs({ project, q: query })}
          placeholder="搜历史对话…"
          className="rounded-lg border border-line px-2 py-1.5 text-[11px]"
        />

        <div className="min-h-0 flex-1 overflow-y-auto">
          <p className="px-1 pb-1 text-[11px] font-medium text-slate-500">历史（{convs.length}）</p>
          <ul className="space-y-1">
            {convs.map((c) => (
              <li key={c.id}>
                <div
                  className={`group rounded-lg border px-2 py-1.5 ${
                    c.id === currentId ? 'border-brand bg-brand/5' : 'border-transparent hover:bg-slate-50'
                  }`}
                >
                  <button type="button" onClick={() => openConv(c.id)} className="block w-full text-left">
                    <span className="line-clamp-2 text-[12px] leading-snug text-ink">{c.title}</span>
                    <span className="mt-0.5 block text-[10px] text-slate-400">
                      {c.message_count} 条 ·{' '}
                      {new Date(c.updated_at).toLocaleString('zh-CN', { hour12: false }).slice(5, 16)}
                    </span>
                  </button>
                  <div className="mt-0.5 flex gap-2 opacity-0 transition group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => renameConv(c)}
                      className="text-[10px] text-slate-500 hover:text-brand"
                    >
                      改名
                    </button>
                    <button
                      type="button"
                      onClick={() => removeConv(c.id)}
                      className="text-[10px] text-slate-500 hover:text-rose-600"
                    >
                      删除
                    </button>
                  </div>
                </div>
              </li>
            ))}
            {convs.length === 0 && (
              <li className="px-1 py-2 text-[11px] text-slate-400">这个项目下还没有对话</li>
            )}
          </ul>
        </div>

        <div className="border-t border-line pt-2">
          <p className="px-1 pb-1 text-[11px] font-medium text-slate-500">技能</p>
          <div className="flex flex-wrap gap-1">
            {skills.map((s) => (
              <button
                key={s.id}
                type="button"
                title={s.desc}
                onClick={() => changeSkill(s.id)}
                className={`rounded border px-1.5 py-0.5 text-[11px] ${
                  s.id === skill ? 'border-brand bg-brand text-white' : 'border-line bg-white text-slate-600'
                }`}
              >
                {s.icon} {s.name}
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* 右栏：当前对话 */}
      <section className="flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">
              {convs.find((c) => c.id === currentId)?.title ?? '新对话'}
            </h1>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {project} · 技能 {activeSkill.icon} {activeSkill.name} · 当前身份 {roleLabel}
              {loadingConv && ' · 读取历史中…'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-800">
              只读 · 不改数据
            </span>
          </div>
        </header>

        <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto p-3">
          {msgs.length === 0 && (
            <div className="space-y-3">
              <p className="text-sm text-slate-600">{activeSkill.desc}</p>
              <div className="flex flex-wrap gap-2">
                {activeSkill.examples.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => send(s)}
                    className="rounded-lg border border-line bg-slate-50 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-100"
                  >
                    {s}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-400">
                {modelSpec && !modelSpec.configured
                  ? `注意：${modelSpec.reason}`
                  : `当前模型：${modelSpec?.label}`}
              </p>
            </div>
          )}

          {msgs.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-xl bg-brand px-3 py-2 text-sm text-white">
                  {m.text}
                </div>
              </div>
            ) : (
              <div key={i} className="flex justify-start">
                <div className="max-w-[92%] space-y-2 rounded-xl border border-line bg-slate-50 px-3 py-2">
                  <p className="whitespace-pre-wrap text-sm text-ink">{m.text}</p>

                  {m.evidence && m.evidence.length > 0 && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-slate-500">证据（{m.evidence.length}）</summary>
                      <ul className="mt-1 space-y-0.5 pl-4 text-slate-600">
                        {m.evidence.map((e, k) => (
                          <li key={k} className="list-disc">
                            {e}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}

                  {m.limitations && m.limitations.length > 0 && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                      <span className="font-medium">限制：</span>
                      {m.limitations.join('；')}
                    </div>
                  )}

                  {m.toolCalls && m.toolCalls.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {m.toolCalls.map((t, k) => (
                        <span
                          key={k}
                          title={t.evidence}
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500"
                        >
                          {t.name}
                        </span>
                      ))}
                    </div>
                  )}

                  {(m.traceId || m.model || m.costUsd !== undefined) && (
                    <p className="font-mono text-[10px] text-slate-400">
                      {m.model ?? ''}
                      {m.traceId ? ` · trace ${m.traceId.slice(0, 8)}` : ''}
                      {m.latencyMs ? ` · ${(m.latencyMs / 1000).toFixed(1)}s` : ''}
                      {m.costUsd !== undefined ? ` · $${m.costUsd.toFixed(6)}` : ''}
                    </p>
                  )}
                </div>
              </div>
            )
          )}

          {busy && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-brand" />
              正在查数据并组织回答…
            </div>
          )}
        </div>

        {error && <p className="px-3 pb-1 text-xs text-rose-700">{error}</p>}

        <div className="border-t border-line p-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send(input);
              }
            }}
            rows={2}
            placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"
            className="w-full resize-none rounded-lg border border-line px-2 py-1.5 text-sm outline-none"
          />
          <div className="flex items-end justify-between gap-2 px-1 pt-1">
            {/* 模型选择：和豆包一样收在输入框右下角，点开才展开，不占顶部空间 */}
            <div className="relative" ref={modelWrapRef}>
              <button
                type="button"
                onClick={() => setModelOpen((v) => !v)}
                className="flex items-center gap-1.5 rounded-lg border border-line bg-white px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
                title={modelSpec?.note}
              >
                <span
                  className={`inline-block h-1.5 w-1.5 rounded-full ${
                    modelSpec?.configured ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                {modelSpec?.label ?? model}
                <span className="text-slate-400">›</span>
              </button>

              {modelOpen && (
                <div className="absolute bottom-full left-0 z-20 mb-2 w-[330px] overflow-hidden rounded-xl border border-line bg-white shadow-xl">
                  <div className="border-b border-line px-3 py-2 text-[11px] text-slate-500">
                    选择模型 · 只影响后续提问，已生成的回答不重跑
                  </div>
                  <ul className="max-h-[320px] overflow-y-auto p-1">
                    {models.map((m) => {
                      const active = m.id === model;
                      return (
                        <li key={m.id}>
                          <button
                            type="button"
                            disabled={!m.configured}
                            onClick={async () => {
                              setModelOpen(false);
                              await changeModel(m.id);
                            }}
                            className={`w-full rounded-lg px-2 py-2 text-left transition ${
                              active ? 'bg-brand/5' : m.configured ? 'hover:bg-slate-50' : 'opacity-55'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12px] font-medium text-ink">{m.label}</span>
                              <span className="flex items-center gap-1">
                                <span className="rounded border border-line px-1 text-[10px] text-slate-500">
                                  {m.speed === '慢' ? '推理' : '快'}
                                </span>
                                {active && <span className="text-[11px] text-brand">✓</span>}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{m.note}</p>
                            <p className="mt-0.5 text-[10px] text-slate-400">
                              ${m.priceIn} / ${m.priceOut} 每百万 tokens
                              {m.configured ? '' : ` · 不可用：${m.reason ?? '未配置'}`}
                            </p>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="border-t border-line px-3 py-1.5 text-[10px] text-slate-400">
                    模型只改变"怎么想"，不改变"能查什么"：工具与权限对所有模型一致
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => send(input)}
              disabled={busy || input.trim() === ''}
              className="shrink-0 rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
            >
              {busy ? '处理中…' : '发送'}
            </button>
          </div>
          <p className="px-1 pt-1 text-[10px] text-slate-400">
            每次调用写 ai_logs（含模型与成本），消息另存 chat_messages；回答不带证据时会写进「限制」
          </p>
        </div>
      </section>
    </div>
  );
}

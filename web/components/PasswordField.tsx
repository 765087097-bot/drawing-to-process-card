'use client';

import { useState } from 'react';

/**
 * 密码输入框：带「显示/隐藏」切换。
 *
 * 为什么留这个开关：粘贴后只能看到一串圆点，粘错框（粘进账号框）或粘了带空格的密码，
 * 光看圆点看不出来。给一个能把明文亮出来的开关，用户一眼就能自查。
 * autoComplete 关掉，避免浏览器密码管理器把旧密码填进去、盖掉刚粘贴的内容。
 */
export default function PasswordField({
  id = 'password',
  name = 'password',
}: {
  id?: string;
  name?: string;
}) {
  const [show, setShow] = useState(false);

  return (
    <div>
      <div className="flex items-baseline justify-between">
        <label htmlFor={id} className="block text-[12px] font-medium text-slate-600">
          密码
        </label>
        <span className="text-[10.5px] text-slate-300">可粘贴 · 点「显示」核对</span>
      </div>
      <div className="relative mt-2">
        <input
          id={id}
          name={name}
          type={show ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          required
          className="h-11 w-full rounded-[10px] border border-slate-200 bg-white pl-3.5 pr-[62px] text-[13.5px] text-[#0f172a] shadow-[0_1px_2px_rgba(15,23,42,0.04)] outline-none transition placeholder:text-slate-300 hover:border-slate-300 focus:border-[#1d4ed8] focus:ring-4 focus:ring-[#1d4ed8]/10"
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-pressed={show}
          className="absolute right-1.5 top-1/2 h-8 -translate-y-1/2 rounded-md px-2.5 text-[11.5px] font-medium text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1d4ed8]/25"
        >
          {show ? '隐藏' : '显示'}
        </button>
      </div>
    </div>
  );
}

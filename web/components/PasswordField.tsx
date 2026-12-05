'use client';

import { useState } from 'react';

/**
 * 密码输入框：带「显示/隐藏」切换。
 *
 * 为什么加这个：粘贴后只能看到一串圆点，粘错框（粘到账号框）或粘了带空格的密码，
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
      <label className="block text-xs font-medium text-slate-600" htmlFor={id}>
        密码
      </label>
      <div className="relative mt-1.5">
        <input
          id={id}
          name={name}
          type={show ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          required
          className="field !py-2 pr-16"
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-[11px] text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
        >
          {show ? '隐藏' : '显示'}
        </button>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
        可以粘贴。看不到内容时点右侧「显示」核对一下，粘进账号框里是最常见的失误。
      </p>
    </div>
  );
}

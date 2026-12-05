'use client';

export default function PrintButton() {
  return (
    <button
      onClick={() => window.print()}
      className="rounded bg-brand px-3 py-1.5 text-xs font-medium text-white"
    >
      打印 / 另存 PDF
    </button>
  );
}

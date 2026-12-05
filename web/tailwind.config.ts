import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#0f172a',
        muted: '#64748b',
        canvas: '#f4f6fa',
        line: '#e3e8f0',
        brand: {
          DEFAULT: '#1d4ed8',
          700: '#1e40af',
          soft: '#eef4ff',
          ring: 'rgba(29,78,216,0.18)',
        },
        accent: '#0ea5e9',
        ok: '#047857',
        warn: '#b45309',
        danger: '#b91c1c',
      },
      boxShadow: {
        card: '0 1px 2px rgba(15,23,42,0.04), 0 4px 16px -8px rgba(15,23,42,0.12)',
        pop: '0 8px 32px -12px rgba(15,23,42,0.24)',
      },
      borderRadius: {
        xl2: '14px',
      },
      fontFamily: {
        sans: [
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'PingFang SC',
          'Hiragino Sans GB',
          'Microsoft YaHei',
          'sans-serif',
        ],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      keyframes: {
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(4px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'box-pulse': {
          '0%,100%': { boxShadow: '0 0 0 0 rgba(29,78,216,0.35)' },
          '50%': { boxShadow: '0 0 0 6px rgba(29,78,216,0)' },
        },
      },
      animation: {
        'fade-up': 'fade-up 220ms ease-out both',
        'box-pulse': 'box-pulse 1.6s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};

export default config;

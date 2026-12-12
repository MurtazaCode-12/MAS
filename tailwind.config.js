/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        background: '#F8FAFC', // 90% Canvas: Light Slate
        surface: '#FFFFFF',    // 90% Surface: Flat Pure White
        'surface-subtle': '#F1F5F9', // Row hover highlight
        'border-default': '#E2E8F0', // 8% Structural Hairline
        'border-strong': '#CBD5E1',
        primary: {
          DEFAULT: '#2563EB', // 2% Royal Cobalt accent & focus
          hover: '#1D4ED8',   // Elevated hover cobalt
          deep: '#1E40AF',
          electric: '#2563EB',
          ring: 'rgba(37, 99, 235, 0.2)',
          light: '#EFF6FF',
        },
        slate: {
          50: '#F8FAFC',
          100: '#F1F5F9',
          200: '#E2E8F0',
          300: '#CBD5E1',
          400: '#94A3B8',
          500: '#64748B',
          600: '#475569',
          700: '#334155',
          800: '#1E293B',
          900: '#0F172A',
        },
        semantic: {
          paidText: '#047857',
          paidBg: '#ECFDF5',
          partialText: '#B45309',
          partialBg: '#FFFBEB',
          overdueText: '#B91C1C',
          overdueBg: '#FEF2F2',
        },
        accent: {
          green: '#047857',
          amber: '#B45309',
          red: '#B91C1C',
        }
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'Roboto Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      borderRadius: {
        control: '6px',
      },
      boxShadow: {
        card: 'none',
        flat: 'none',
        'flat-sm': 'none',
      },
      transitionDuration: {
        ui: '150ms',
      }
    },
  },
  plugins: [],
};

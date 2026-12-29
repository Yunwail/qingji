/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        // Apple / Sure 极致克制中性灰阶（消除默认蓝灰感，适配 OLED 炭黑暗色模式）
        slate: {
          50: '#F5F5F7',
          100: '#ECEEF1',
          200: '#E2E4E9',
          300: '#CBCFD6',
          400: '#8E929B',
          500: '#6E717A',
          600: '#52555E',
          700: '#35373E',
          800: '#222226',
          900: '#151518',
          950: '#0A0A0C'
        },
        brand: {
          50: '#ecfdf5',
          100: '#d1fae5',
          200: '#a7f3d0',
          300: '#6ee7b7',
          400: '#34d399',
          500: '#10b981',
          600: '#059669',
          700: '#047857'
        }
      }
    }
  },
  plugins: []
};

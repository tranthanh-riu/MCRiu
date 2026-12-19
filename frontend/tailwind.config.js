import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    path.join(__dirname, 'index.html'),
    path.join(__dirname, 'src/**/*.{js,ts,jsx,tsx}'),
  ],
  darkMode: 'class',
  theme: {
    extend: {
      // Bảng màu riêng của MC Panel. Ghi đè "slate" và "emerald" để mọi component
      // đang dùng hai màu này tự đổi theo, không cần sửa từng file.
      colors: {
        // Nền "obsidian": xám than hơi ánh xanh lá
        slate: {
          50: '#f3f6f4',
          100: '#e4e9e6',
          200: '#c9d1cc',
          300: '#a6b1ab',
          400: '#7f8b85',
          500: '#5f6a64',
          600: '#454e49',
          700: '#323935',
          800: '#222825',
          900: '#161a18',
          950: '#0c0e0d',
        },
        // Màu nhấn "xanh cỏ" Minecraft
        emerald: {
          50: '#effce9',
          100: '#dbf7cd',
          200: '#bbef9f',
          300: '#94e26a',
          400: '#72d043',
          500: '#55b52a',
          600: '#3f8f1d',
          700: '#336f1a',
          800: '#2b5719',
          900: '#264a19',
          950: '#102908',
        },
      },
      fontFamily: {
        sans: ['"Inter Variable"', 'ui-sans-serif', 'system-ui', '"Segoe UI"', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', 'ui-monospace', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 0 0 rgb(255 255 255 / 0.04) inset, 0 8px 24px -12px rgb(0 0 0 / 0.6)',
        glow: '0 0 0 1px rgb(114 208 67 / 0.35), 0 8px 28px -8px rgb(85 181 42 / 0.45)',
      },
      keyframes: {
        // Chỉ dùng opacity: transform trên phần tử cha sẽ làm lệch các modal position: fixed
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
      },
      animation: {
        'fade-in': 'fade-in 0.2s ease-out',
      },
    },
  },
  plugins: [],
};

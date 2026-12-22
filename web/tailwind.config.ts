import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        pitch: {
          50: '#f2f8f4',
          100: '#dcebe1',
          // 300 is the green for text on the dark background: #2f7d4f reads at
          // 3.6:1 there, which fails AA for small text, and this one is 9.9:1.
          300: '#7fcba1',
          500: '#2f7d4f',
          600: '#246340',
          700: '#1b4b31',
          900: '#0d2419',
        },
        ink: {
          800: '#1b1d1c',
          900: '#121413',
        },
      },
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', 'Segoe UI', 'Roboto', 'Helvetica', 'Arial', 'sans-serif'],
      },
    },
  },
  plugins: [],
};

export default config;

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './app/**/*.{js,jsx,ts,tsx}',
    './src/**/*.{js,jsx,ts,tsx}',
  ],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        'bg-primary': '#0B0E14',
        'bg-surface': '#151A23',
        'bg-elevated': '#1E2532',
        'accent-cyan': '#00E5FF',
        'accent-orange': '#FF6B2B',
        'text-primary': '#F3F6FA',
        'text-secondary': '#94A3B8',
        'status-green': '#22C55E',
        'status-yellow': '#F59E0B',
        'status-red': '#EF4444',
      },
    },
  },
  plugins: [],
};

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:35110',
    },
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      output: {
        // React / AntD 很少变动，单独分包便于长缓存；ECharts 随懒加载的 /trends 单独成块
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          antd: ['antd', '@ant-design/icons', '@ant-design/v5-patch-for-react-19'],
        },
      },
    },
  },
});

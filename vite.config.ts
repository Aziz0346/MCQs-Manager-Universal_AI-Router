import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
    proxy: {
      '/hf-api': {
        target: 'https://router.huggingface.co/hf-inference',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/hf-api/, ''),
        secure: true,
      },
      '/vertex-proxy': {
        target: 'https://jysfawvowkoxcskchczo.supabase.co/functions/v1/vertex-proxy',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/vertex-proxy/, ''),
        secure: true,
      },
      '/groq-api': {
        target: 'https://api.groq.com/openai/v1/chat/completions',
        changeOrigin: true,
        rewrite: () => '',
        secure: true,
      },
      '/openrouter-api': {
        target: 'https://openrouter.ai/api/v1/chat/completions',
        changeOrigin: true,
        rewrite: () => '',
        secure: true,
      },
    },
  },
  plugins: [react(), mode === "development" && componentTagger()].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));

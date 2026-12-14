import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['GROQ_', 'RAHNUMA_']);
  return {
    plugins: [react(), {
      name: 'rahnuma-assistant-dev-api',
      configureServer(server) {
        server.middlewares.use('/api/assistant', async (req, res) => {
          const { handleAssistant } = await import('./api/assistant.js');
          await handleAssistant(req, res, { apiKey: env.GROQ_API_KEY, model: env.RAHNUMA_AI_MODEL });
        });
      },
    }],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    optimizeDeps: {
      exclude: ['lucide-react'],
    },
  };
});

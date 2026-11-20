import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({plugins:[react()],base:'/api/protected/ondas/',build:{sourcemap:false}});

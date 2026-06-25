import react from '@vitejs/plugin-react-swc'
import { defineConfig } from 'vite'

export default defineConfig({
  base: '/subtensor-runtime-tracker',
  plugins: [react()],
})

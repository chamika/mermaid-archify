import { defineConfig } from 'vitest/config';
import { faIcons } from './vite-plugin-fa-icons';
import { fontFace } from './vite-plugin-font-face';
import { viewerBundle } from './vite-plugin-viewer-bundle';

export default defineConfig({
  plugins: [faIcons(), viewerBundle(), fontFace()],
  test: {
    environment: 'happy-dom',
    setupFiles: ['test/helpers/dom.ts'],
    include: ['test/**/*.test.ts'],
    // The SVG serializer embeds the viewer's CSS (`?inline`), which vitest leaves empty by default.
    css: { include: [/src\/viewer\/.*\.css/] },
  },
});

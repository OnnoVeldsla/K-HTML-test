import { defineConfig, devices } from '@playwright/test';
// Serveert de map _pages/ waarin site/ als submap kurg-r3/ staat (zoals https://<gebruiker>.github.io/<repo>/).
export default defineConfig({
  testDir: '.', timeout: 60000, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:8765' },
  webServer: { command: 'python3 -m http.server 8765 --bind 127.0.0.1 --directory ../../_pages', url: 'http://127.0.0.1:8765/kurg-r3/', reuseExistingServer: false },
  projects: [{ name: 'webkit-iphone', use: { ...devices['iPhone 15 landscape'] } }, { name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

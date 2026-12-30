// Régénère public/icons (demande Playwright : `npx playwright install chromium`).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = new URL('../public/icons/', import.meta.url).pathname;
const train = (c, s = 1.7) => `<g fill="none" stroke="${c}" stroke-width="${s}" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="12" height="12.5" rx="3"/><path d="M6 10.5h12M9 16.5 7.5 20M15 16.5l1.5 3.5M9.2 13.5h.01M14.8 13.5h.01"/></g>`;
const mark = { ok: '<path d="M18 7 10 16l-4-4"/>', warn: '<circle cx="12" cy="12" r="7"/><path d="M12 8v4l2.5 1.5"/>', bad: '<path d="M7 7l10 10M17 7 7 17"/>', plan: '<path d="M12 7v6M12 16.5h.01"/>' };
const color = { ok: '#1E6B3E', warn: '#C25E12', bad: '#B02A2A', plan: '#5B6168' };
const icons = {
  'icon-192': [192, `<rect width="24" height="24" rx="5.4" fill="#15171A"/>${train('#fff')}<circle cx="18.4" cy="5.6" r="2.4" fill="#4CB978"/>`],
  'maskable-512': [512, `<rect width="24" height="24" fill="#15171A"/><g transform="translate(3.6 3.6) scale(.7)">${train('#fff')}<circle cx="18.4" cy="5.6" r="2.4" fill="#4CB978"/></g>`],
  badge: [96, train('#fff', 2.2)],
  ...Object.fromEntries(Object.keys(mark).map((k) => [k, [192, `<circle cx="12" cy="12" r="12" fill="${color[k]}"/><g fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${mark[k]}</g>`]])),
};
icons['icon-512'] = [512, icons['icon-192'][1]];
const browser = await chromium.launch(), page = await browser.newPage();
for (const [name, [size, body]] of Object.entries(icons)) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" style="display:block">${body}</svg>`);
  await page.screenshot({ path: `${dir}${name}.png`, omitBackground: true });
}
await browser.close();

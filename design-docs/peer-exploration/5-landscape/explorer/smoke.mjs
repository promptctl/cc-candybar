// Opens the built page in the installed Chrome, walks intro → characteristic → project, and
// screenshots each step into /tmp. Fails on any page error.
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';

const page_ = fileURLToPath(new URL('../site/index.html', import.meta.url));
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto('file://' + page_);
await page.waitForTimeout(2500);
await page.screenshot({ path: '/tmp/ccland/shot-1-intro.png' });
await page.getByRole('button', { name: 'Feeds data back into Claude' }).first().click();
await page.waitForTimeout(2500);
await page.screenshot({ path: '/tmp/ccland/shot-2-trait.png' });
await page.locator('aside .row button.ref').first().click();
await page.waitForTimeout(2500);
await page.screenshot({ path: '/tmp/ccland/shot-3-project.png' });
await page.fill('input', 'pet');
await page.waitForTimeout(300);
await page.screenshot({ path: '/tmp/ccland/shot-4-search.png' });
await page.fill('input', '');
// a project with a captured bar: the terminal must draw it
await page.fill('input', 'pyccsl');
await page.waitForTimeout(300);
await page.locator('.hits button').first().click();
await page.waitForTimeout(1500);
if ((await page.locator('.strip .xterm-rows').count()) === 0) errors.push('no terminal drawn for a captured bar');
await page.screenshot({ path: '/tmp/ccland/shot-4b-bar.png' });
await page.mouse.move(500, 480);
await page.mouse.move(520, 470, { steps: 5 });
await page.waitForTimeout(400);
await page.screenshot({ path: '/tmp/ccland/shot-5-lens.png' });
await page.getByTitle('hide the panel').click();
await page.waitForTimeout(800);
await page.screenshot({ path: '/tmp/ccland/shot-6-collapsed.png' });
await page.locator('input[type=range]').fill('10');
await page.mouse.move(520, 470, { steps: 5 });
await page.waitForTimeout(600);
await page.screenshot({ path: '/tmp/ccland/shot-7-scale10.png' });
// A narrow screen keeps the graph controls and the detail panel reachable.
await page.setViewportSize({ width: 390, height: 844 });
await page.getByTitle('show the panel').click();
await page.getByTitle('hide the panel').click();
await page.getByTitle('show the panel').click();
await page.getByRole('button', { name: '2×' }).click();
await page.locator('.bar > input').fill('pyccsl');
await page.locator('.hits button').first().click();
const panel = await page.locator('aside').boundingBox();
if (!panel || panel.x < 0 || panel.x + panel.width > 390 || panel.y <= 0) errors.push('detail panel does not fit below the graph');
await browser.close();
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log('ok');

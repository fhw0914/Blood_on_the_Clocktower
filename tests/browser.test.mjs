// Run against an already running web frontend connected to a real backend.
// Example: TEST_WEB_URL=http://localhost:5173 CHROMIUM_PATH=/usr/bin/chromium npm run test:browser
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';

const webUrl = process.env.TEST_WEB_URL || 'http://localhost:5173';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const visible = locator => locator.waitFor({ state: 'visible' });

async function perform(page, name) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/commands') && r.request().method() === 'POST'),
    button(page, name).click()
  ]);
  assert.ok(response.ok(), name + ' returned HTTP ' + response.status());
}

async function fitsScreen(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'horizontal viewport overflow');
}

test('six independent Chromium contexts use the bilingual frontend from invitation to a second round', { timeout: 150000 }, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    headless: true
  });
  t.after(() => browser.close());
  const contexts = [];
  const pages = [];
  const errors = [];
  for (let i = 0; i < 6; i++) {
    const context = await browser.newContext({viewport: i === 0 ? {width:1366,height:900} : {width:390,height:844}, locale:'zh-CN'});
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', err => errors.push(err.name + ': ' + err.message));
    pages.push(page);
  }
  const [host, ...players] = pages;
  await host.goto(webUrl);
  await fitsScreen(host);
  await button(host, '创建房间').first().click();
  await host.getByLabel(/昵称/).fill('浏览器主持');
  await host.locator('form').getByRole('button', { name: /创建|进入/ }).last().click();
  await visible(host.getByRole('heading', {name:'等待入座'}));
  await button(host, '邀请朋友').click();
  const invite = await host.getByLabel('邀请链接', {exact:true}).inputValue();
  assert.match(invite, /#\/room\/[A-Z2-9]{6}$/);
  for (const [i, page] of players.entries()) {
    await page.goto(invite);
    await page.getByLabel(/昵称/).fill('玩家 ' + (i + 1));
    await page.locator('form').getByRole('button', {name: /加入|入座|进入/}).last().click();
    await visible(button(page, '准备就绪'));
    await perform(page, '准备就绪');
    await visible(button(page, '取消准备'));
    await fitsScreen(page);
  }

  await visible(host.getByText('5 / 5 已准备', {exact:true}));
  await button(host, '编写身份卡').click();
  for (let i = 0; i < 5; i++) {
    await host.getByLabel('角色名称', {exact:true}).nth(i).fill('自拟角色 ' + i);
    await host.getByLabel(/^能力与提示/).nth(i).fill('private clue ' + i);
  }
  await button(host, '发放身份卡').click();
  await perform(host, '确认秘密发放');
  for (const [i,page] of players.entries()) {
    await button(page, '我的手牌').click();
    await button(page, '查看私有手牌').click();
    await visible(page.getByText('private clue ' + i,{exact:true}));
    await button(page, '遮挡手牌').click();
    assert.equal(await page.getByText('private clue ' + i,{exact:true}).count(),0);
    await button(page, '桌面').click();
  }
  // Refresh on the invitation recovers the same private seat without rejoining.
  await players[0].reload();
  await visible(players[0].getByRole('heading', {name:'身份已发放'}));
  await button(players[0],'EN').click();
  await button(players[0],'My cards').click();
  await button(players[0],'Reveal private cards').click();
  await visible(players[0].getByText('private clue 0',{exact:true}));
  await button(players[0],'Table').click();

  await button(host, '主持管理').click();
  await host.getByLabel('下一阶段名称', {exact:true}).fill('港口议事');
  await perform(host, '推进阶段');
  await host.getByLabel('赞成 / 反对议题', {exact:true}).fill('是否结束讨论？');
  await perform(host, '发起投票');
  await button(host,'桌面').click();
  await perform(players[0],'Yes');
  await perform(players[1],'反对');
  await button(host,'结束计票').click();
  await perform(host,'确认');
  await visible(players[0].getByText(/^Yes\s+1$/));
  await visible(players[1].getByText(/^反对\s+1$/));

  await button(players[2], '聊天').click();
  const sample = '<img src=x onerror="window.injected=true">';
  await players[2].getByLabel('发送到公共讨论', {exact:true}).fill(sample);
  await perform(players[2], '发送');
  await host.getByRole('navigation', {name:'房间区域'}).getByRole('button', {name:/聊天/}).click();
  await visible(host.getByText(sample,{exact:true}));
  assert.equal(await host.getByRole('log').locator('img').count(),0);

  await button(host,'主持管理').click();
  await host.getByLabel('本局公开结果', {exact:true}).fill('主持人结算完毕');
  await button(host,'结束本局').click();
  await perform(host,'确认');
  await visible(players[0].getByRole('heading',{name:'Round ended'}));
  await button(host,'同房重开').click();
  await perform(host,'确认');
  await visible(host.getByRole('heading',{name:'等待入座'}));
  await visible(button(players[0],'Ready up'));
  await button(host,'主持管理').click();
  await button(host,'关闭房间').click();
  await perform(host,'确认');
  await visible(players[0].getByRole('heading',{name:'Room closed'}));
  assert.deepEqual(errors,[]);
});

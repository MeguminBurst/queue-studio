import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createApi } from '../server/http.ts'
import { Scheduler } from '../server/scheduler.ts'
import { Store } from '../server/store.ts'

const executablePath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium',
].find((p) => p && existsSync(p))
if (!executablePath) throw new Error('Set CHROME_PATH to an installed Chromium browser')
assert.ok(existsSync('public/index.html'), 'Run npm run build before UI tests')
const dir = process.env.SHOTS
if (dir) mkdirSync(dir, { recursive: true })
const db = new Store(':memory:')
db.seed(true)
const worker = new Scheduler(db)
const { server, endStreams } = createApi(db)
const errors = []
let browser, page
async function capture(name) {
  if (dir) {
    const dismiss = page.getByRole('button', { name: '关闭提示' })
    if (await dismiss.isVisible()) await dismiss.click({ timeout: 800 }).catch(() => {})
    await page.screenshot({ path: join(dir, name + '.png'), fullPage: true, animations: 'disabled' })
  }
}
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ executablePath, headless: true })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    locale: 'zh-CN',
    acceptDownloads: true,
  })
  page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('dialog', (dialog) => dialog.accept())
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const press = async (name, scope) => btn(name, scope).click()
  const nav = async (key) =>
    page
      .locator('aside a[href="#/' + key + '"]')
      .first()
      .click()
  const heading = async (name) => page.getByRole('heading', { name, exact: true }).first().waitFor()
  const l = (sel) => page.locator(sel)
  await page.goto(base)
  worker.start()
  await heading('运行中心')
  await l('.focus .node[data-node="region"].running').waitFor()
  await capture('running')
  await l('.focus .node[data-node="sorted"].succeeded').waitFor()
  await capture('overview')
  assert.equal(await l('.runs-table tbody tr').count(), 3)
  await l('[data-node="sorted"]').click()
  await l('.data-table tbody tr').first().waitFor()
  assert.equal(await l('.data-table tbody tr').count(), 9)
  assert.match(await l('.data-table').innerText(), /\/export/)
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'CSV', exact: true }).click(),
  ])
  assert.match(await readFile(await dl.path(), 'utf8'), /dimension.*key/)
  await capture('output')
  await press('执行时间线')
  await l('.bars i.retry').waitFor()
  assert.equal(await l('.bars i').count(), 7)
  await capture('timeline')
  await l('.tabs button').filter({ hasText: '事件记录' }).click()
  assert.match(await l('.eventlog').innerText(), /模拟故障/)
  console.log('PASS overview → graph → CSV download → attempt timeline → event log')

  await nav('failed')
  await l('.runs-table tbody tr').first().click()
  await heading('故障恢复演练')
  await capture('recovery')
  await press('排除模拟故障并续跑')
  await l('[data-node="final"].succeeded').waitFor()
  assert.equal(db.detail(2).jobs.find((j) => j.id === 'regions').cycle, 1)
  assert.equal(db.detail(2).jobs.find((j) => j.id === 'codes').cycle, 2)
  console.log('PASS failure triage and selective replay')
  await nav('flows')
  await l('.flow-card').filter({ hasText: '接口耗时分析' }).getByRole('link', { name: '编辑' }).click()
  await heading('编辑工作流')
  await l('.node[data-node="region"]').click()
  await press('试算所选节点')
  await l('.data-table tbody tr').first().waitFor()
  await capture('workflow')
  await nav('flows')
  await page.getByRole('link', { name: '新建工作流', exact: true }).click()
  await heading('新建工作流')
  await page.getByLabel('工作流名称').fill('站点得分排名')
  await l('.editor input[type=file]').setInputFiles({
    name: 'input.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('tag,score\none,3\ntwo,9\nthree,7'),
  })
  await page.getByLabel('要添加的操作').selectOption('sort')
  await press('添加节点')
  await page.getByLabel('列名', { exact: true }).fill('score')
  await press('试算所选节点')
  await l('.data-table tbody tr').first().waitFor()
  assert.match(await l('.data-table tbody tr').first().innerText(), /two/)
  await capture('editor')
  await press('保存并运行')
  await page.locator('dialog[open]').waitFor()
  await press('确认运行')
  await heading('站点得分排名')
  await l('[data-node="n2"].succeeded').waitFor()
  assert.equal(db.result(4, 'n2')[0].score, '9')
  console.log('PASS import, edit, preview and dispatch')

  await nav('flows')
  const card = l('.flow-card').filter({ hasText: '站点得分排名' })
  await card.getByRole('link', { name: '编辑' }).click()
  await heading('编辑工作流')
  await page.getByPlaceholder('说明用途和预期结果').fill('browser test')
  await press('保存')
  await card.getByText('v2').waitFor()
  const [json] = await Promise.all([
    page.waitForEvent('download'),
    card.getByTitle('导出当前版本（含输入数据）').click(),
  ])
  const spec = JSON.parse(await readFile(await json.path(), 'utf8'))
  assert.equal(spec.description, 'browser test')
  await card.getByTitle('归档工作流').click()
  await press('已归档')
  await card.getByTitle('还原工作流').click()
  await press('使用中')
  await card.waitFor()
  await nav('plans')
  await press('新建计划')
  await press('创建计划')
  await l('tbody tr').first().waitFor()
  await press('暂停')
  await press('启用')
  await page.getByTitle('删除计划').click()
  await l('.empty').waitFor()
  console.log('PASS revision, export, archive, restore and periodic plans')

  await nav('settings')
  await press('2')
  await l('.concurrency .primary').filter({ hasText: '2' }).waitFor()
  await press('暂停调度')
  await btn('恢复调度').waitFor()
  await press('发起运行')
  await press('确认运行')
  await heading('站点得分排名')
  await press('暂停运行')
  await press('继续运行')
  await btn('暂停运行').waitFor()
  await press('取消运行')
  await l('.badge.cancelled').first().waitFor()
  await press('恢复调度')
  await btn('暂停调度').waitFor()
  assert.equal(db.detail(5).run.status, 'cancelled')
  assert.equal(db.settings().concurrency, 2)
  console.log('PASS concurrency control, pause, resume, cancel and status refresh')
  await nav('')
  await page.getByLabel('搜索运行').fill('站点得分排名')
  await l('.runs-table tbody tr').nth(2).waitFor({ state: 'detached' })
  assert.equal(await l('.runs-table tbody tr').count(), 2)
  await page.getByLabel('状态筛选').selectOption('cancelled')
  await l('.runs-table tbody tr').nth(1).waitFor({ state: 'detached' })
  assert.equal(await l('.runs-table tbody tr').count(), 1)
  await nav('flows')
  await card.getByRole('link', { name: '编辑' }).click()
  await heading('编辑工作流')
  await page.getByLabel('输入数据', { exact: true }).fill('tag,score\none,10\ntwo,9\nfour,5')
  await press('保存并运行')
  await press('确认运行')
  await l('[data-node="n2"].succeeded').waitFor()
  await press('对比运行')
  await page.getByLabel('对齐方式').selectOption('tag')
  await l('.diff-counts').getByText('不变 1', { exact: true }).waitFor()
  for (const expected of ['新增 1', '移除 1', '修改 1'])
    assert.ok((await l('.diff-counts').innerText()).includes(expected))
  await capture('comparison')
  console.log('PASS compare two workflow revisions by a unique key')
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of ['', 'run/3/sorted', 'flows', 'edit/1', 'settings', 'plans', 'failed']) {
    await page.goto(base + '/#/' + path)
    await page.reload()
    await l('main h1').first().waitFor()
    await page.waitForTimeout(250)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    assert.ok(overflow < 2, 'page overflow: ' + path + ' ' + overflow)
    if (!path) await capture('mobile')
  }
  await press('打开菜单')
  await nav('flows')
  await heading('工作流')
  assert.deepEqual(errors, [])
  console.log('PASS filters and seven mobile routes, no console errors')
} catch (error) {
  if (page) {
    await capture('failure').catch(() => {})
    console.error(
      page.url(),
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-900),
      errors,
    )
  }
  throw error
} finally {
  await browser?.close()
  worker.stop()
  endStreams()
  server.close()
  server.closeAllConnections()
  db.close()
}

// 单一真源同步脚本、云函数调用封装、公共测试脚手架与 menu DI 工厂的回归测试
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { SHARED_TARGETS, checkShared, syncShared } = require('../scripts/syncShared.js')
const { getFamilyCode, callCloud } = require('../utils/cloudCall.js')
const clientSleepRule = require('../utils/sleepRatingRule.js')
const cloudSleepRule = require('../cloudfunctions/sleepRecord/sleepRatingRule.js')
const { createWxMock, loadPageDef } = require('./helpers/wxMock.js')

const ROOT = path.join(__dirname, '..')
const tests = []
function test(name, fn) { tests.push({ name, fn }) }

test('syncShared checks and repairs drifted copies in an isolated temp workspace', () => {
  assert.strictEqual(checkShared(ROOT).ok, true)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-feeding-sync-'))
  try {
    fs.mkdirSync(path.join(tmpDir, 'shared'), { recursive: true })
    for (const srcName of Object.keys(SHARED_TARGETS)) {
      fs.copyFileSync(path.join(ROOT, 'shared', srcName), path.join(tmpDir, 'shared', srcName))
    }
    assert.strictEqual(checkShared(tmpDir).ok, false)

    const synced = syncShared(tmpDir)
    assert.ok(synced.length >= 10)
    assert.strictEqual(checkShared(tmpDir).ok, true)

    // Corrupt one target copy and verify drift detection + repair
    const targetRel = SHARED_TARGETS['sleepRatingRule.js'][0]
    fs.writeFileSync(path.join(tmpDir, targetRel), '// drifted\n')
    const drifted = checkShared(tmpDir)
    assert.strictEqual(drifted.ok, false)
    assert.strictEqual(drifted.drifted.length, 1)
    assert.strictEqual(drifted.drifted[0].target, targetRel)

    const repaired = syncShared(tmpDir)
    assert.deepStrictEqual(repaired, [targetRel])
    assert.strictEqual(checkShared(tmpDir).ok, true)

    // Unmapped file in shared/ must be flagged
    fs.writeFileSync(path.join(tmpDir, 'shared', 'orphanRule.js'), 'module.exports = {}\n')
    const unmapped = checkShared(tmpDir)
    assert.strictEqual(unmapped.ok, false)
    assert.deepStrictEqual(unmapped.unmappedSources, ['orphanRule.js'])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('client and cloud sleepRatingRule copies share identical rating logic', () => {
  const cases = [
    [[0, 0, 0], 'good'],
    [[1, 1, 0], 'good'],
    [[1, 0, 1], 'good'],
    [[2, 1, 1], 'fair'],
    [[2, 2, 0], 'fair'],
    [[2, 0, 2], 'fair'],
    [[3, 2, 1], 'fair'],
    [[3, 1, 2], 'fair'],
    [[4, 2, 2], 'poor'],
    [[3, 3, 0], 'poor'],
    [[3, 0, 3], 'poor'],
    [[0], 'good'],
    [[1], 'good'],
    [[2], 'fair'],
    [[3], 'fair'],
    [[4], 'poor'],
    [[null], '']
  ]
  for (const [args, expected] of cases) {
    assert.strictEqual(clientSleepRule.ratingFromWakeCount(...args), expected)
    assert.strictEqual(cloudSleepRule.ratingFromWakeCount(...args), expected)
  }
})

test('callCloud injects familyCode, unwraps success results, and propagates structured errors', async () => {
  const prevWx = global.wx
  const mock = createWxMock({
    initialStorage: { familyCode: 'FAM_TEST' },
    callFunction(req) {
      if (req.name === 'okFn') return Promise.resolve({ result: { success: true, data: [1, 2] } })
      if (req.name === 'bizFail') return Promise.resolve({ result: { success: false, error: '记录不存在' } })
      return Promise.reject(new Error('network down'))
    }
  })
  global.wx = mock.wx
  try {
    assert.strictEqual(getFamilyCode(), 'FAM_TEST')
    assert.strictEqual(getFamilyCode(' CUSTOM '), 'CUSTOM')

    const okRes = await callCloud('okFn', { action: 'list' })
    assert.deepStrictEqual(okRes.data, [1, 2])
    assert.strictEqual(mock.cloudCalls[0].data.familyCode, 'FAM_TEST')

    await callCloud('okFn', { action: 'ping' }, { withFamilyCode: false })
    assert.strictEqual(mock.cloudCalls[1].data.familyCode, undefined)

    await assert.rejects(
      () => callCloud('bizFail', { action: 'save' }, { toastOnError: true }),
      err => err.message === '记录不存在' && err.cloudFunction === 'bizFail' && err.result && err.result.success === false
    )
    assert.strictEqual(mock.toasts.length, 1)
    assert.strictEqual(mock.toasts[0].title, '记录不存在')

    await assert.rejects(
      () => callCloud('netFail', { action: 'save' }),
      err => err.message === 'network down' && err.cloudFunction === 'netFail'
    )
    assert.strictEqual(mock.toasts.length, 1, 'toastOnError defaults to false')
  } finally {
    global.wx = prevWx
  }
})

test('pages/menu injects fresh dateUtil into library sub-module on entry reload', () => {
  // Warm module cache first
  loadPageDef(path.join(ROOT, 'pages/menu/menu.js'))
  const datePath = require.resolve(path.join(ROOT, 'utils/date.js'))
  const realDate = require(datePath)
  let monthsBetweenCalls = 0
  require.cache[datePath] = {
    id: datePath,
    filename: datePath,
    loaded: true,
    exports: {
      ...realDate,
      monthsBetween(...args) {
        monthsBetweenCalls += 1
        return realDate.monthsBetween(...args)
      }
    }
  }
  try {
    const menuDef = loadPageDef(path.join(ROOT, 'pages/menu/menu.js'))
    const menuData = require(path.join(ROOT, 'utils/menuData.js'))
    const plan = menuData.generateWeeklyMenu({
      birthDate: '2026-02-24',
      weekStart: '2026-10-19',
      unlockedFoods: ['米粉', '南瓜', '西兰花']
    })
    const page = {
      ...menuDef,
      data: {
        ...JSON.parse(JSON.stringify(menuDef.data)),
        birthDate: '2026-02-24',
        currentPlan: plan,
        selectedDayIndex: 0,
        unlockedFoods: ['米粉', '南瓜', '西兰花'],
        excludedIngredients: []
      },
      setData(patch) { Object.assign(this.data, patch) }
    }
    page.replaceDish({ currentTarget: { dataset: { mealType: 'lunch', dishIndex: 0 } } })
    assert.strictEqual(monthsBetweenCalls, 1, 'menu library sub-module must use injected dateUtil from menu.js')
    assert.strictEqual(page.data.viewMode, 'hall')
  } finally {
    delete require.cache[datePath]
  }
})

;(async () => {
  let failed = 0
  for (const entry of tests) {
    try {
      await entry.fn()
      console.log('ok - ' + entry.name)
    } catch (err) {
      failed += 1
      console.error('not ok - ' + entry.name)
      console.error(err.stack || err)
    }
  }
  process.exitCode = failed ? 1 : 0
})()

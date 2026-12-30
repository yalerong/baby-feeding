const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const backup = require('../scripts/exportBackup.js')

function test(name, fn) {
  try {
    fn()
    console.log('ok - ' + name)
  } catch (err) {
    console.error('not ok - ' + name)
    throw err
  }
}

test('csvEscape quotes commas/newlines and neutralizes spreadsheet formula injection', () => {
  assert.strictEqual(backup.csvEscape('普通文本'), '普通文本')
  assert.strictEqual(backup.csvEscape('a,b'), '"a,b"')
  assert.strictEqual(backup.csvEscape('=SUM(A1:A2)'), "'=SUM(A1:A2)")
  assert.strictEqual(backup.csvEscape('  +1+1'), "'  +1+1")
  assert.strictEqual(backup.csvEscape('-cmd'), "'-cmd")
  assert.strictEqual(backup.csvEscape('@attr'), "'@attr")
  assert.strictEqual(backup.csvEscape(['流涕', '咳嗽']), '流涕 / 咳嗽')
})

test('exportBackup reads JSON/JSONL, filters by family, writes BOM CSVs and summary, and refuses overwrite', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'baby-backup-test-'))
  const inDir = path.join(tmpRoot, 'in')
  const outDir = path.join(tmpRoot, 'out')
  fs.mkdirSync(inDir, { recursive: true })
  try {
    fs.writeFileSync(path.join(inDir, 'feeding_records.jsonl'), [
      JSON.stringify({ _id: 'f1', familyCode: 'FAM-A', date: '2026-12-15', time: '08:00', formula: 150, total: 150, waterMl: 20, note: '=1+1' }),
      JSON.stringify({ _id: 'f2', familyCode: 'FAM-B', date: '2026-12-15', time: '09:00', formula: 120, total: 120 })
    ].join('\n'))
    fs.writeFileSync(path.join(inDir, 'growth_records.json'), JSON.stringify([
      { _id: 'g1', familyCode: 'FAM-A', date: '2026-12-10', weight: 9.2, height: 73.5, head: 45.4, note: '儿保' }
    ]))
    fs.writeFileSync(path.join(inDir, 'health_records.json'), JSON.stringify([
      { _id: 'h1', familyCode: 'FAM-A', date: '2026-12-14', time: '20:00', temperature: 38.5, medicineName: '布洛芬', dosage: '2.5ml', symptoms: ['咳嗽', '流涕'] }
    ]))
    fs.writeFileSync(path.join(inDir, 'daily_care_records.json'), JSON.stringify([
      { _id: 'dc1', familyCode: 'FAM-A', date: '2026-12-15', time: '08:30', itemName: '乳果糖', dosage: '5ml', note: '兑温水' },
      { _id: 'dc2', familyCode: 'FAM-B', date: '2026-12-15', time: '09:00', itemName: '乳果糖', dosage: '5ml' }
    ]))
    fs.writeFileSync(path.join(inDir, 'sleep_records.json'), JSON.stringify([
      { _id: 's1', familyCode: 'FAM-A', startDate: '2026-12-15', startTime: '13:00', endDate: '2026-12-15', endTime: '14:30', durationMinutes: 90, ongoing: false },
      { _id: 's2', familyCode: 'FAM-A', recordType: 'night_rating', startDate: '2026-12-15', wakeCount: 1, firstHalfWakeCount: 0, secondHalfWakeCount: 1, rating: 'good', note: '一觉到天亮', ongoing: false },
      { _id: 's3', familyCode: 'FAM-A', recordType: 'night_rating', startDate: '2026-12-16', wakeCount: 3, firstHalfWakeCount: 0, secondHalfWakeCount: 3, rating: 'fair', note: '后半夜醒3次', ongoing: false }
    ]))

    const res = backup.exportBackup(inDir, outDir, { familyCode: 'FAM-A', exportedAt: '2026-12-15T10:00:00.000Z' })
    assert.strictEqual(res.counts.feeding_records, 1, 'other family must be filtered out')
    assert.strictEqual(res.counts.growth_records, 1)
    assert.strictEqual(res.counts.health_records, 1)
    assert.strictEqual(res.counts.daily_care_records, 1)
    assert.strictEqual(res.counts.sleep_records, 3)

    const fullJson = JSON.parse(fs.readFileSync(path.join(outDir, 'backup-full.json'), 'utf8'))
    assert.strictEqual(fullJson.familyCode, 'FAM-A')
    assert.strictEqual(fullJson.collections.growth_records[0].head, 45.4)

    const feedingCsv = fs.readFileSync(path.join(outDir, 'feeding_records.csv'), 'utf8')
    assert.ok(feedingCsv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM for Excel')
    assert.ok(feedingCsv.includes("'=1+1"), 'formula note must be neutralized in CSV')
    assert.ok(!feedingCsv.includes('FAM-B'))

    const growthCsv = fs.readFileSync(path.join(outDir, 'growth_records.csv'), 'utf8')
    assert.ok(growthCsv.includes('45.4'))

    const sleepCsv = fs.readFileSync(path.join(outDir, 'sleep_records.csv'), 'utf8')
    assert.ok(sleepCsv.includes('夜间评级,夜醒次数,前半夜夜醒,后半夜夜醒'))
    assert.ok(sleepCsv.includes('夜间评级,2026-12-14,,2026-12-15,,,优,1,0,1,'), 'night_rating CSV row must align to sleep night date and wake date')
    assert.ok(sleepCsv.includes('夜间评级,2026-12-15,,2026-12-16,,,差,3,0,3,'), '0+3 single-half wake must export with effective poor rating')

    const dailyCareCsv = fs.readFileSync(path.join(outDir, 'daily_care_records.csv'), 'utf8')
    assert.ok(dailyCareCsv.startsWith('\uFEFF') && dailyCareCsv.includes('乳果糖,5ml,兑温水') && !dailyCareCsv.includes('FAM-B'))

    const summaryMd = fs.readFileSync(path.join(outDir, 'baby-summary.md'), 'utf8')
    assert.ok(summaryMd.includes('头围：45.4 cm'))
    assert.ok(summaryMd.includes('夜间睡眠评级：共 2 晚（优 1 / 良 0 / 差 1）'))
    assert.ok(summaryMd.includes('日常调理与用药') && summaryMd.includes('涉及：乳果糖'))
    assert.ok(summaryMd.includes('FAM-A'))

    // 拒绝覆盖已存在目录中的备份文件
    assert.throws(() => backup.exportBackup(inDir, outDir, { familyCode: 'FAM-A' }), /已存在/)

    // 同集合同时存在 .json 和 .jsonl 时拒绝静默选一
    fs.writeFileSync(path.join(inDir, 'growth_records.jsonl'), JSON.stringify({ _id: 'g2', familyCode: 'FAM-A' }))
    assert.throws(() => backup.exportBackup(inDir, path.join(tmpRoot, 'out2'), { familyCode: 'FAM-A' }), /同时存在/)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

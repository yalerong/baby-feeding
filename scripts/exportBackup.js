// 离线备份与导出工具：读取云开发导出的 JSON/JSONL 集合文件，按家庭过滤并输出完整 JSON、Excel 兼容 CSV 与 Markdown 成长报告。
// 纯离线运行，不连接云数据库，且拒绝覆盖已存在的输出文件。
const fs = require('fs')
const path = require('path')
const sleepLog = require('../utils/sleepLog.js')

const COLLECTIONS = [
  'feeding_records',
  'growth_records',
  'vaccine_records',
  'food_trials',
  'milestone_records',
  'health_records',
  'daily_care_records',
  'sleep_records',
  'weekly_menus',
  'custom_dishes',
  'supplement_records',
  'daily_reviews',
  'families'
]

const NIGHT_RATING_LABELS = { good: '优', fair: '良', poor: '差' }

function shiftDateUtc(dateStr, deltaDays) {
  const match = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return ''
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays))
  return dt.toISOString().slice(0, 10)
}

function readExportFile(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim()
  if (!text) return []
  const rows = text.startsWith('[')
    ? JSON.parse(text)
    : text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  if (!Array.isArray(rows)) throw new Error(`${path.basename(filePath)} 须为 JSON 数组或 JSONL`)
  return rows
}

function findCollectionFile(inputDir, name) {
  const matches = ['.json', '.jsonl']
    .map(ext => path.join(inputDir, name + ext))
    .filter(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile())
  if (matches.length > 1) {
    throw new Error(`集合 ${name} 同时存在 .json 和 .jsonl 文件，请仅保留其中一份`)
  }
  return matches[0] || ''
}

function loadCollections(inputDir) {
  if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
    throw new Error(`输入目录不存在：${inputDir}`)
  }
  const result = {}
  const foundFiles = []
  COLLECTIONS.forEach(name => {
    const file = findCollectionFile(inputDir, name)
    if (file) {
      result[name] = readExportFile(file)
      foundFiles.push(path.basename(file))
    } else {
      result[name] = []
    }
  })
  return { collections: result, foundFiles }
}

function filterByFamily(collections, familyCode) {
  const out = {}
  const target = familyCode ? String(familyCode).trim() : ''
  Object.keys(collections).forEach(name => {
    const rows = Array.isArray(collections[name]) ? collections[name] : []
    out[name] = target ? rows.filter(row => row && row.familyCode === target) : rows.slice()
  })
  return out
}

function sortRecords(name, rows) {
  const copy = rows.slice()
  const cmp = (a, b) => String(a || '').localeCompare(String(b || ''))
  if (name === 'feeding_records' || name === 'health_records' || name === 'daily_care_records') {
    return copy.sort((a, b) => cmp(a.date, b.date) || cmp(a.time, b.time) || cmp(a._id, b._id))
  }
  if (name === 'sleep_records') {
    return copy.sort((a, b) => cmp(a.startDate, b.startDate) || cmp(a.startTime, b.startTime) || cmp(a._id, b._id))
  }
  if (name === 'growth_records' || name === 'supplement_records' || name === 'daily_reviews') {
    return copy.sort((a, b) => cmp(a.date, b.date) || cmp(a._id, b._id))
  }
  if (name === 'vaccine_records') {
    return copy.sort((a, b) => cmp(a.plannedDate, b.plannedDate) || cmp(a.vaccineName, b.vaccineName) || (Number(a.dose) || 0) - (Number(b.dose) || 0))
  }
  return copy.sort((a, b) => cmp(a._id, b._id))
}

function csvEscape(value) {
  if (value === undefined || value === null) return ''
  let str = Array.isArray(value) ? value.join(' / ') : String(value)
  // 防 Excel/WPS 公式注入（含前导空白后的 = + - @ 或前导制表符/回车）
  if (/^[\t\r ]*[=+\-@]/.test(str) || /^[\t\r]/.test(str)) str = `'${str}`
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`
  return str
}

function buildCsv(headers, rows, mapper) {
  const lines = [headers.map(csvEscape).join(',')]
  rows.forEach(row => {
    lines.push(mapper(row).map(csvEscape).join(','))
  })
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

function buildMarkdownSummary(collections, familyCode, exportedAt) {
  const lines = [
    '# 宝宝成长与喂养备份摘要',
    '',
    `- 导出时间：${exportedAt}`,
    `- 家庭范围：${familyCode || '全部家庭'}`,
    '',
    '## 集合记录数',
    '',
    '| 集合 | 记录数 |',
    '| --- | ---: |'
  ]
  COLLECTIONS.forEach(name => {
    lines.push(`| \`${name}\` | ${collections[name].length} |`)
  })

  const feeding = collections.feeding_records
  if (feeding.length > 0) {
    lines.push('', '## 喂养概览', '')
    lines.push(`- 时间跨度：${feeding[0].date || '-'} ~ ${feeding[feeding.length - 1].date || '-'}`)
    lines.push(`- 喂养总条数：${feeding.length}`)
  }

  const growth = collections.growth_records
  if (growth.length > 0) {
    const rev = growth.slice().reverse()
    const latestWeight = rev.find(r => r.weight > 0)
    const latestHeight = rev.find(r => r.height > 0)
    const latestHead = rev.find(r => r.head > 0)
    lines.push('', '## 最近体格记录', '')
    if (latestWeight) lines.push(`- 体重：${latestWeight.weight} kg（${latestWeight.date || '-'}）`)
    if (latestHeight) lines.push(`- 身高：${latestHeight.height} cm（${latestHeight.date || '-'}）`)
    if (latestHead) lines.push(`- 头围：${latestHead.head} cm（${latestHead.date || '-'}）`)
  }

  const trials = collections.food_trials
  if (trials.length > 0) {
    const unlocked = trials.filter(t => t.status === 'unlocked').map(t => t.foodName)
    const allergic = trials.filter(t => t.status === 'allergic')
    lines.push('', '## 辅食试吃', '')
    lines.push(`- 已解锁（${unlocked.length}）：${unlocked.join('、') || '无'}`)
    if (allergic.length > 0) {
      lines.push(`- 疑似过敏（${allergic.length}）：${allergic.map(a => `${a.foodName}${a.allergyNote ? '（' + a.allergyNote + '）' : ''}`).join('；')}`)
    }
  }

  const vaccines = collections.vaccine_records
  if (vaccines.length > 0) {
    const done = vaccines.filter(v => v.status === 'completed').length
    lines.push('', '## 疫苗计划', '')
    lines.push(`- 已接种 ${done} / ${vaccines.length} 剂`)
  }

  if (collections.health_records.length > 0) {
    lines.push('', '## 发热与用药', '')
    lines.push(`- 共 ${collections.health_records.length} 条记录`)
  }

  if (collections.daily_care_records.length > 0) {
    const items = Array.from(new Set(collections.daily_care_records.map(r => r.itemName).filter(Boolean)))
    lines.push('', '## 日常调理与用药', '')
    lines.push(`- 共 ${collections.daily_care_records.length} 条记录${items.length > 0 ? '（涉及：' + items.join('、') + '）' : ''}`)
  }

  if (collections.sleep_records.length > 0) {
    const nightRatings = collections.sleep_records.filter(r => r.recordType === 'night_rating')
    const timed = collections.sleep_records.filter(r => r.recordType !== 'night_rating')
    lines.push('', '## 睡眠与小睡', '')
    lines.push(`- 计时睡眠/小睡：共 ${timed.length} 条`)
    if (nightRatings.length > 0) {
      const counts = { good: 0, fair: 0, poor: 0 }
      nightRatings.forEach(r => {
        const eff = sleepLog.getEffectiveNightRating(r) || r.rating
        if (counts[eff] !== undefined) counts[eff] += 1
      })
      lines.push(`- 夜间睡眠评级：共 ${nightRatings.length} 晚（优 ${counts.good} / 良 ${counts.fair} / 差 ${counts.poor}）`)
    }
  }

  return lines.join('\n') + '\n'
}

function buildBackupOutputs(rawCollections, { familyCode = '', exportedAt = new Date().toISOString() } = {}) {
  const filtered = filterByFamily(rawCollections, familyCode)
  const sorted = {}
  const counts = {}
  COLLECTIONS.forEach(name => {
    sorted[name] = sortRecords(name, filtered[name] || [])
    counts[name] = sorted[name].length
  })

  const files = {
    'backup-full.json': JSON.stringify({
      exportedAt,
      familyCode: familyCode || null,
      counts,
      collections: sorted
    }, null, 2) + '\n',
    'feeding_records.csv': buildCsv(
      ['日期', '时间', '家庭码', '母乳(ml)', '奶粉(ml)', '总奶量(ml)', '饮水(ml)', '大便', '大便说明', '辅食', '辅食名称', '辅食克数(g)', '备注'],
      sorted.feeding_records,
      r => [
        r.date, r.time, r.familyCode,
        r.breastMilk || 0, r.formula || 0, r.total || 0, r.waterMl || 0,
        r.stool ? '是' : '否', r.stoolDesc || '',
        r.solidFood ? '是' : '否', r.solidFoodDishName || '', r.solidFoodGrams || 0,
        r.note || ''
      ]
    ),
    'growth_records.csv': buildCsv(
      ['日期', '家庭码', '体重(kg)', '身高(cm)', '头围(cm)', '备注'],
      sorted.growth_records,
      r => [r.date, r.familyCode, r.weight ?? '', r.height ?? '', r.head ?? '', r.note || '']
    ),
    'vaccine_records.csv': buildCsv(
      ['疫苗名称', '类别', '剂次', '状态', '计划日期', '实际接种日期', '家庭码', '备注'],
      sorted.vaccine_records,
      r => [r.vaccineName, r.category, r.dose, r.status, r.plannedDate, r.actualDate || '', r.familyCode, r.note || '']
    ),
    'health_records.csv': buildCsv(
      ['日期', '时间', '家庭码', '体温(℃)', '药物名称', '剂量', '伴随症状', '备注'],
      sorted.health_records,
      r => [r.date, r.time, r.familyCode, r.temperature ?? '', r.medicineName || '', r.dosage || '', r.symptoms || [], r.note || '']
    ),
    'daily_care_records.csv': buildCsv(
      ['日期', '时间', '家庭码', '项目', '剂量', '备注'],
      sorted.daily_care_records,
      r => [r.date, r.time, r.familyCode, r.itemName || '', r.dosage || '', r.note || '']
    ),
    'sleep_records.csv': buildCsv(
      ['类型', '日期/入睡日期', '入睡时间', '醒来日期', '醒来时间', '时长(分钟)', '夜间评级', '夜醒次数', '前半夜夜醒', '后半夜夜醒', '进行中', '家庭码', '备注'],
      sorted.sleep_records,
      r => {
        const isNight = r.recordType === 'night_rating'
        const metrics = isNight ? sleepLog.extractNightWakeMetrics(r) : null
        const effectiveRating = isNight ? (sleepLog.getEffectiveNightRating(r) || r.rating || '') : ''
        const nightDate = isNight ? (shiftDateUtc(r.startDate, -1) || r.startDate) : r.startDate
        return [
          isNight ? '夜间评级' : '计时小睡',
          nightDate,
          isNight ? '' : (r.startTime || ''),
          isNight ? (r.startDate || '') : (r.endDate || ''),
          isNight ? '' : (r.endTime || ''),
          isNight ? '' : (r.durationMinutes || 0),
          isNight ? (NIGHT_RATING_LABELS[effectiveRating] || effectiveRating) : '',
          isNight && metrics.wakeCount !== null ? metrics.wakeCount : '',
          isNight && metrics.firstHalfWakeCount !== null ? metrics.firstHalfWakeCount : '',
          isNight && metrics.secondHalfWakeCount !== null ? metrics.secondHalfWakeCount : '',
          r.ongoing ? '是' : '否',
          r.familyCode,
          r.note || ''
        ]
      }
    ),
    'baby-summary.md': buildMarkdownSummary(sorted, familyCode, exportedAt)
  }

  return { files, counts }
}

function exportBackup(inputDir, outputDir, options = {}) {
  const { collections, foundFiles } = loadCollections(inputDir)
  if (foundFiles.length === 0) {
    throw new Error(`输入目录中未找到已知集合的 .json / .jsonl 导出文件：${inputDir}`)
  }
  const { files, counts } = buildBackupOutputs(collections, options)
  if (Object.keys(files).some(name => fs.existsSync(path.join(outputDir, name)))) {
    throw new Error('输出目录中已存在备份文件，请使用新的空目录避免覆盖')
  }
  fs.mkdirSync(outputDir, { recursive: true })
  Object.entries(files).forEach(([name, content]) => {
    fs.writeFileSync(path.join(outputDir, name), content, { flag: 'wx', encoding: 'utf8' })
  })
  return { foundFiles, counts, outputFiles: Object.keys(files) }
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2)
    const [inputDir, outputDir, ...rest] = args
    if (!inputDir || !outputDir) {
      throw new Error('用法：node scripts/exportBackup.js <导出目录> <输出目录> [--family <家庭码>]')
    }
    let familyCode = ''
    for (let i = 0; i < rest.length; i += 2) {
      if (rest[i] !== '--family' || !rest[i + 1] || rest[i + 1].startsWith('--')) {
        throw new Error('仅支持可选参数：--family <家庭码>')
      }
      familyCode = rest[i + 1]
    }
    const result = exportBackup(inputDir, outputDir, { familyCode })
    console.log(`已读取 ${result.foundFiles.length} 个导出文件（${result.foundFiles.join(', ')}），生成 ${result.outputFiles.length} 个归档文件到 ${outputDir}。`)
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}

module.exports = {
  COLLECTIONS,
  readExportFile,
  loadCollections,
  filterByFamily,
  csvEscape,
  buildCsv,
  buildBackupOutputs,
  exportBackup
}

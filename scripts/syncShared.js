// 同步 shared/ 单一真源到各云函数和小程序目录，保持微信原生独立部署结构且杜绝多份副本漂移。
// 用法：
//   npm run sync-shared   将 shared/ 覆盖同步到所有声明的目标路径
//   npm run check-shared  校验所有目标路径与 shared/ 字节完全一致（CI 守门）
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const SHARED_DIR = path.join(ROOT, 'shared')

const SHARED_TARGETS = {
  'milkValidation.js': [
    'cloudfunctions/addRecord/milkValidation.js',
    'cloudfunctions/batchFeeding/milkValidation.js',
    'cloudfunctions/updateRecord/milkValidation.js'
  ],
  'validation.js': [
    'cloudfunctions/addRecord/validation.js',
    'cloudfunctions/updateRecord/validation.js'
  ],
  'photoCleanup.js': [
    'cloudfunctions/deleteRecord/photoCleanup.js',
    'cloudfunctions/updateRecord/photoCleanup.js'
  ],
  'fetchAll.js': [
    'cloudfunctions/getRecords/fetchAll.js',
    'cloudfunctions/homeSummary/fetchAll.js'
  ],
  'reviewId.js': [
    'cloudfunctions/dailyReview/reviewId.js',
    'cloudfunctions/homeSummary/reviewId.js'
  ],
  'sleepRatingRule.js': [
    'utils/sleepRatingRule.js',
    'cloudfunctions/sleepRecord/sleepRatingRule.js'
  ]
}

function listUnmappedSharedFiles(rootDir = ROOT) {
  const dir = path.join(rootDir, 'shared')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => entry.name)
    .filter(name => !Object.prototype.hasOwnProperty.call(SHARED_TARGETS, name))
}

function checkShared(rootDir = ROOT) {
  const drifted = []
  const missingSources = []
  const unmappedSources = listUnmappedSharedFiles(rootDir)

  for (const [srcName, targets] of Object.entries(SHARED_TARGETS)) {
    const srcPath = path.join(rootDir, 'shared', srcName)
    if (!fs.existsSync(srcPath)) {
      missingSources.push(`shared/${srcName}`)
      continue
    }
    const srcBuf = fs.readFileSync(srcPath)
    for (const relTarget of targets) {
      const targetPath = path.join(rootDir, relTarget)
      if (!fs.existsSync(targetPath)) {
        drifted.push({ source: `shared/${srcName}`, target: relTarget, reason: 'missing' })
        continue
      }
      const targetBuf = fs.readFileSync(targetPath)
      if (!srcBuf.equals(targetBuf)) {
        drifted.push({ source: `shared/${srcName}`, target: relTarget, reason: 'content mismatch' })
      }
    }
  }

  return {
    ok: missingSources.length === 0 && unmappedSources.length === 0 && drifted.length === 0,
    missingSources,
    unmappedSources,
    drifted
  }
}

function syncShared(rootDir = ROOT) {
  const updated = []
  for (const [srcName, targets] of Object.entries(SHARED_TARGETS)) {
    const srcPath = path.join(rootDir, 'shared', srcName)
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing shared source: shared/${srcName}`)
    }
    const srcBuf = fs.readFileSync(srcPath)
    for (const relTarget of targets) {
      const targetPath = path.join(rootDir, relTarget)
      const exists = fs.existsSync(targetPath)
      if (exists && srcBuf.equals(fs.readFileSync(targetPath))) continue
      fs.mkdirSync(path.dirname(targetPath), { recursive: true })
      fs.writeFileSync(targetPath, srcBuf)
      updated.push(relTarget)
    }
  }
  return updated
}

if (require.main === module) {
  const checkOnly = process.argv.includes('--check')
  if (checkOnly) {
    const report = checkShared(ROOT)
    if (!report.ok) {
      if (report.missingSources.length) console.error('Missing shared sources:', report.missingSources.join(', '))
      if (report.unmappedSources.length) console.error('Unmapped files in shared/:', report.unmappedSources.join(', '))
      for (const item of report.drifted) {
        console.error(`Out of sync (${item.reason}): ${item.target} <- ${item.source}`)
      }
      console.error('Run "npm run sync-shared" to synchronize.')
      process.exit(1)
    }
    console.log('All shared files are in sync.')
  } else {
    const updated = syncShared(ROOT)
    if (updated.length) {
      console.log('Synced files:\n' + updated.map(f => `  - ${f}`).join('\n'))
    } else {
      console.log('All shared files are already up to date.')
    }
  }
}

module.exports = { SHARED_DIR, SHARED_TARGETS, checkShared, syncShared }

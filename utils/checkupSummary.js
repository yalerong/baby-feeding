const dateUtil = require('./date.js')
const growthStandards = require('./growthStandards.js')
const milestones = require('./developmentMilestones.js')
const sleepLog = require('./sleepLog.js')

function sortGrowthDesc(records) {
  return (records || []).slice().sort((a, b) => {
    if ((b.date || '') !== (a.date || '')) return (b.date || '').localeCompare(a.date || '')
    return String(b._id || '').localeCompare(String(a._id || ''))
  })
}

function formatGrowthMetric(sorted, field, unit, digits, birthDate, measure) {
  const latest = sorted.find(r => typeof r[field] === 'number' && r[field] > 0)
  if (!latest) return '暂无记录'
  const prev = sorted.slice(sorted.indexOf(latest) + 1).find(r => typeof r[field] === 'number' && r[field] > 0)
  const parts = [`${latest[field]} ${unit}（${latest.date}）`]
  if (prev) {
    const diff = latest[field] - prev[field]
    parts.push(`较上次 ${diff >= 0 ? '+' : ''}${diff.toFixed(digits)} ${unit}`)
  }
  if (birthDate) {
    const age = dateUtil.ageInMonths(birthDate, latest.date)
    if (age !== null && age >= 0) {
      const pct = growthStandards.percentileOf(measure, 'boy', age, latest[field])
      if (pct !== null) parts.push(`WHO 约第 ${Math.round(pct)} 百分位`)
    }
  }
  return parts.join('，')
}

function buildPediatricCheckupSummary({
  babyBirthDate = '',
  today = dateUtil.todayStr(),
  growthRecords = [],
  stats7d = null,
  foodTrials = null,
  vaccines = null,
  milestoneRecords = null,
  healthRecords = null,
  sleepRecords = undefined,
  dailyCareRecords = undefined,
  unavailableSections = []
} = {}) {
  const ageText = babyBirthDate ? dateUtil.ageText(babyBirthDate, today) : ''
  const ageMonths = babyBirthDate ? dateUtil.monthsBetween(babyBirthDate, today) : null
  const lines = [
    `宝宝儿保综合摘要（整理日期：${today}）`,
    babyBirthDate ? `月龄：${ageText}（出生日期 ${babyBirthDate}）` : '月龄：未设置出生日期'
  ]

  // 一、近期体格发育
  const sortedGrowth = sortGrowthDesc(growthRecords)
  lines.push('', '【一、近期体格发育（WHO 男宝参考）】')
  lines.push(`- 体重：${formatGrowthMetric(sortedGrowth, 'weight', 'kg', 2, babyBirthDate, 'weight')}`)
  lines.push(`- 身高：${formatGrowthMetric(sortedGrowth, 'height', 'cm', 1, babyBirthDate, 'height')}`)
  lines.push(`- 头围：${formatGrowthMetric(sortedGrowth, 'head', 'cm', 1, babyBirthDate, 'head')}`)

  // 二、近 7 天喂养与排便
  lines.push('', '【二、近 7 天喂养与排便（不含今日）】')
  const dailyStats = stats7d && Array.isArray(stats7d.dailyStats) ? stats7d.dailyStats : null
  if (!dailyStats) {
    lines.push('- 喂养统计暂未拉取成功')
  } else if (dailyStats.length === 0) {
    lines.push('- 近 7 天暂无喂养记录')
  } else {
    const milkDays = dailyStats.filter(d => (d.total || 0) > 0)
    const waterDays = dailyStats.filter(d => (d.waterMl || 0) > 0)
    const solidDays = dailyStats.filter(d => (d.solidGrams || 0) > 0)
    const totalMilk = milkDays.reduce((s, d) => s + (d.total || 0), 0)
    const totalBreast = milkDays.reduce((s, d) => s + (d.breast || 0), 0)
    const totalFormula = milkDays.reduce((s, d) => s + (d.formula || 0), 0)
    const totalWater = waterDays.reduce((s, d) => s + (d.waterMl || 0), 0)
    const totalSolidGrams = solidDays.reduce((s, d) => s + (d.solidGrams || 0), 0)
    const totalStool = dailyStats.reduce((s, d) => s + (d.stool || 0), 0)
    if (milkDays.length > 0) {
      const avgMilk = Math.round(totalMilk / milkDays.length)
      const breakdown = totalBreast > 0
        ? `（母乳日均 ${Math.round(totalBreast / milkDays.length)}ml，奶粉日均 ${Math.round(totalFormula / milkDays.length)}ml）`
        : ''
      lines.push(`- 奶量：日均 ${avgMilk}ml${breakdown}（统计 ${milkDays.length} 天）`)
    } else {
      lines.push('- 奶量：近 7 天暂无喝奶记录')
    }
    if (waterDays.length > 0) {
      lines.push(`- 饮水：日均 ${Math.round(totalWater / waterDays.length)}ml（有饮水 ${waterDays.length} 天）`)
    }
    if (solidDays.length > 0) {
      lines.push(`- 辅食：日均 ${Math.round(totalSolidGrams / solidDays.length)}g（有辅食 ${solidDays.length} 天）`)
    }
    const stoolDetail = dailyStats.length === 7
      ? `近 7 天共 ${totalStool} 次（日均 ${(totalStool / 7).toFixed(1)} 次）`
      : `近 7 天窗口内有记录 ${dailyStats.length} 天，共 ${totalStool} 次（记录日均 ${(totalStool / dailyStats.length).toFixed(1)} 次）`
    lines.push(`- 大便：${stoolDetail}`)
  }

  // 三、辅食解锁与疑似过敏
  lines.push('', '【三、辅食解锁与过敏观察】')
  if (!Array.isArray(foodTrials)) {
    lines.push('- 辅食试吃数据暂未拉取成功')
  } else {
    const unlocked = foodTrials.filter(t => t && t.status === 'unlocked')
    const tracking = foodTrials.filter(t => t && t.status === 'tracking' && (t.trialCount || 0) > 0)
    const allergic = foodTrials.filter(t => t && t.status === 'allergic')
    lines.push(`- 已解锁食材：${unlocked.length} 种${unlocked.length > 0 ? '（' + unlocked.slice(0, 15).map(t => t.foodName).join('、') + (unlocked.length > 15 ? ' 等' : '') + '）' : ''}`)
    if (tracking.length > 0) {
      lines.push(`- 试吃进行中：${tracking.map(t => `${t.foodName}(${t.trialCount}/3)`).join('、')}`)
    }
    if (allergic.length > 0) {
      lines.push(`- 疑似过敏（${allergic.length} 种）：${allergic.map(t => `${t.foodName}${t.allergyDate ? '[' + t.allergyDate + ']' : ''}${t.allergyNote ? '：' + t.allergyNote : ''}`).join('；')}`)
    } else {
      lines.push('- 疑似过敏：无')
    }
  }

  // 四、疫苗接种
  lines.push('', '【四、疫苗接种】')
  if (!Array.isArray(vaccines)) {
    lines.push('- 疫苗数据暂未拉取成功')
  } else {
    const completed = vaccines.filter(v => v && v.status === 'completed')
      .sort((a, b) => (b.actualDate || b.plannedDate || '').localeCompare(a.actualDate || a.plannedDate || ''))
    const plannedSoonCutoff = dateUtil.addDays(today, 30)
    const dueOrSoon = vaccines.filter(v => v && v.status === 'planned' && v.plannedDate && v.plannedDate <= plannedSoonCutoff)
      .sort((a, b) => a.plannedDate.localeCompare(b.plannedDate))
    lines.push(`- 已接种：${completed.length} 剂${completed.length > 0 ? '；最近接种：' + completed.slice(0, 3).map(v => `${v.vaccineName}第${v.dose}剂(${v.actualDate || v.plannedDate})`).join('、') : ''}`)
    if (dueOrSoon.length > 0) {
      lines.push(`- 待接种（已逾期或 30 天内）：${dueOrSoon.slice(0, 5).map(v => `${v.vaccineName}第${v.dose}剂(${v.plannedDate}${v.plannedDate < today ? '已逾期' : ''})`).join('、')}`)
    } else {
      lines.push('- 待接种（30 天内）：无')
    }
  }

  // 五、发育里程碑
  lines.push('', '【五、发育里程碑】')
  if (!Array.isArray(milestoneRecords)) {
    lines.push('- 发育里程碑数据暂未拉取成功')
  } else {
    const refMonth = milestones.getReferenceMonth(ageMonths)
    const checklist = milestones.buildChecklist(refMonth, milestoneRecords)
    const items = checklist.groups.reduce((all, g) => all.concat(g.items), [])
    const yesCount = items.filter(i => i.status === 'yes').length
    const notYetItems = items.filter(i => i.status === 'notYet')
    const unsureItems = items.filter(i => i.status === 'unsure')
    lines.push(`- 当前参考（${refMonth} 个月清单）：已记录 ${checklist.recordedCount}/${checklist.total} 项（已观察到 ${yesCount}，还没观察到 ${notYetItems.length}，不确定 ${unsureItems.length}）`)
    if (notYetItems.length > 0) {
      lines.push(`- 还没观察到：${notYetItems.map(i => i.title + (i.note ? `（${i.note}）` : '')).join('；')}`)
    }
    if (unsureItems.length > 0) {
      lines.push(`- 不确定：${unsureItems.map(i => i.title + (i.note ? `（${i.note}）` : '')).join('；')}`)
    }
  }

  // 六、近 7 天发热与用药
  lines.push('', '【六、近 7 天发热与用药】')
  if (!Array.isArray(healthRecords)) {
    lines.push('- 发热/用药数据暂未拉取成功')
  } else {
    const weekStart = dateUtil.addDays(today, -6)
    const recent = healthRecords.filter(r => r && r.date && r.date >= weekStart && r.date <= today)
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || ''))
    if (recent.length === 0) {
      lines.push('- 近 7 天无发热或用药记录')
    } else {
      const temps = recent.filter(r => typeof r.temperature === 'number' && Number.isFinite(r.temperature))
      const peak = temps.reduce((best, r) => (!best || r.temperature > best.temperature ? r : best), null)
      const meds = recent.filter(r => r.medicineName)
      const syms = Array.from(new Set(recent.flatMap(r => Array.isArray(r.symptoms) ? r.symptoms : []).filter(Boolean)))
      if (peak) lines.push(`- 最高体温：${peak.temperature.toFixed(1)}℃（${peak.date} ${peak.time || ''}）`)
      if (meds.length > 0) lines.push(`- 用药：${meds.map(m => `${m.date.slice(5)} ${m.time || ''} ${m.medicineName}${m.dosage ? ' ' + m.dosage : ''}`).join('；')}`)
      if (syms.length > 0) lines.push(`- 伴随症状：${syms.join('、')}`)
    }
  }

  // 七、近 7 天睡眠（可选）
  if (sleepRecords !== undefined) {
    lines.push('', '【七、近 7 天睡眠】')
    if (!Array.isArray(sleepRecords)) {
      lines.push('- 睡眠数据暂未拉取成功')
    } else {
      const sleepSummary = sleepLog.summarizeRecentSleep(sleepRecords, { days: 7, today })
      const { ratings, napDays, avgNapCount, avgNapText } = sleepSummary
      if (ratings.total === 0 && napDays === 0) {
        lines.push('- 近 7 天暂无睡眠记录')
      } else {
        if (ratings.total > 0) {
          const halfPart = ratings.halfWakeNights > 0
            ? `（前半夜均 ${ratings.avgFirstHalfWake} 次 / 后半夜均 ${ratings.avgSecondHalfWake} 次）`
            : ''
          const wakePart = ratings.wakeCountNights > 0 ? `，平均夜醒 ${ratings.avgWakeCount} 次/晚${halfPart}` : ''
          lines.push(`- 夜间睡眠评级：近 7 晚窗口已评 ${ratings.total} 晚（优 ${ratings.good} / 良 ${ratings.fair} / 差 ${ratings.poor}${wakePart}）`)
          if (ratings.poorNotes.length > 0) {
            lines.push(`- 较差夜晚备注：${ratings.poorNotes.join('；')}`)
          }
        }
        if (napDays > 0) {
          lines.push(`- 白天小睡：近 7 天窗口有记录 ${napDays} 天（记录日均 ${avgNapCount} 次，共约 ${avgNapText}）`)
        }
      }
    }
  }

  // 八、近 14 天日常调理用药（有记录时展示）
  if (Array.isArray(dailyCareRecords) && dailyCareRecords.length > 0) {
    const careStart = dateUtil.addDays(today, -13)
    const recentCare = dailyCareRecords
      .filter(r => r && r.date && r.date >= careStart && r.date <= today && r.itemName)
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')))
    if (recentCare.length > 0) {
      const byItem = new Map()
      recentCare.forEach(r => {
        const entry = byItem.get(r.itemName) || { dates: new Set(), doses: 0, dosages: [] }
        entry.dates.add(r.date)
        entry.doses += 1
        if (r.dosage && entry.dosages[entry.dosages.length - 1] !== r.dosage) {
          entry.dosages.push(r.dosage)
        }
        byItem.set(r.itemName, entry)
      })
      lines.push('', '【八、近 14 天日常调理用药】')
      byItem.forEach((info, name) => {
        const dosageTrail = info.dosages.length > 0 ? `（剂量：${info.dosages.join(' → ')}）` : ''
        lines.push(`- ${name}：服用 ${info.dates.size} 天 / 共 ${info.doses} 次${dosageTrail}`)
      })
    }
  }

  if (Array.isArray(unavailableSections) && unavailableSections.length > 0) {
    lines.push('', `注：部分云端模块暂未拉取（${unavailableSections.join('、')}），不影响其余已汇总内容。`)
  }
  lines.push('', '本摘要由家庭日常记录自动汇总，供儿保沟通参考，不替代专业医疗评估。')
  return lines.join('\n')
}

module.exports = {
  buildPediatricCheckupSummary
}

// 统计页「睡眠统计」子模块（无模块级可变状态，由 stats.js 注入依赖）

function shiftDateStr(dateStr, deltaDays) {
  const match = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return ''
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + (parseInt(deltaDays, 10) || 0))
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
}

function emptySleepSummary() {
  return {
    recordedNights: 0,
    goodCount: 0,
    fairCount: 0,
    poorCount: 0,
    goodPct: 0,
    fairPct: 0,
    poorPct: 0,
    wakeCountNights: 0,
    avgWakeCount: null,
    halfWakeNights: 0,
    firstHalfWakeTotal: 0,
    secondHalfWakeTotal: 0,
    avgFirstHalfWake: null,
    avgSecondHalfWake: null,
    firstHalfPct: 0,
    secondHalfPct: 0,
    napDays: 0,
    napCountTotal: 0,
    avgNapMinutes: 0,
    avgNapText: ''
  }
}

function emptySleepTrend() {
  return {
    visible: false,
    tone: 'neutral',
    title: '',
    subtitle: '',
    halfSummary: ''
  }
}

function formatDayFeeding(date, stat) {
  if (!date || !stat) return ''
  const parts = []
  const totalMilk = Number(stat.total) || 0
  const waterMl = Number(stat.waterMl) || 0
  const stoolCount = stat.stoolCount !== undefined ? (Number(stat.stoolCount) || 0) : (Number(stat.stool) || 0)
  const solidGrams = Number(stat.solidGrams) || 0
  if (totalMilk > 0) parts.push(`奶量 ${totalMilk}ml`)
  if (waterMl > 0) parts.push(`饮水 ${waterMl}ml`)
  if (solidGrams > 0) parts.push(`辅食 ${solidGrams}g`)
  if (stoolCount > 0) parts.push(`大便 ${stoolCount}次`)
  if (!parts.length) return ''
  return `当日(${date.slice(5)})：${parts.join(' · ')}`
}

async function requestSleepRecords({ familyCode, startDate, endDateExclusive }) {
  let timer
  try {
    const { result } = await Promise.race([
      wx.cloud.callFunction({
        name: 'sleepRecord',
        data: { action: 'list', familyCode, startDate, endDateExclusive }
      }),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('sleepRecord timeout')), 15000)
      })
    ])
    if (!result || !result.success || !Array.isArray(result.data)) {
      throw new Error((result && result.error) || 'invalid sleep response')
    }
    return result.data
  } finally {
    clearTimeout(timer)
  }
}

function sleepStatsErrorText(err) {
  const message = String(err && (err.errMsg || err.message) || err)
  if (/timeout|timed out|超时/i.test(message)) return '睡眠统计加载超时'
  if ((err && Number(err.errCode) === -504002) || /-504002|code exit unexpected/.test(message)) {
    return '睡眠云函数执行失败（-504002）'
  }
  return '暂时无法加载睡眠统计'
}

function createSleepStatsMethods({ dateUtil, pageSnapshot, sleepLog }) {
  return {
    sleepStatsContext(monthOverride) {
      const familyCode = wx.getStorageSync('familyCode') || ''
      const today = dateUtil.todayStr()
      const currentMonth = today.slice(0, 7)
      const latestNightDate = shiftDateStr(today, -1)
      const latestNightMonth = latestNightDate ? latestNightDate.slice(0, 7) : currentMonth
      let baseMonth = monthOverride || this.data.sleepMonth || latestNightMonth
      if (!monthOverride && this.data.sleepToday && this.data.sleepToday !== today &&
        (this.data.sleepMonth === this.data.sleepLatestNightMonth || this.data.sleepMonth === this.data.sleepCurrentMonth)) {
        baseMonth = latestNightMonth
      }
      const requested = sleepLog.parseMonthStr(baseMonth, today)
      const month = requested > currentMonth ? currentMonth : requested
      const key = familyCode ? pageSnapshot.key({ operation: 'sleepMonth', familyCode, month, today }) : ''
      return { familyCode, today, currentMonth, latestNightDate, latestNightMonth, month, key }
    },

    isCurrentSleepStats(context, seq) {
      return this._statsActive !== false &&
        this.data.statsSection === 'sleep' &&
        this._sleepStatsSeq === seq &&
        this.sleepStatsContext(context.month).key === context.key
    },

    buildSelectedSleepDay(cell) {
      if (!cell || !cell.inMonth) return null
      const dayStat = this._sleepFeedByDate ? this._sleepFeedByDate.get(cell.date) : null
      return {
        date: cell.date,
        wakeDate: cell.wakeDate || shiftDateStr(cell.date, 1),
        isToday: Boolean(cell.isToday),
        isLastNight: Boolean(cell.isLastNight),
        canEditNight: Boolean(cell.canEditNight),
        rating: cell.rating,
        ratingManual: Boolean(cell.ratingManual),
        ratingLabel: cell.ratingLabel,
        wakeCount: cell.wakeCount,
        firstHalfWakeCount: cell.firstHalfWakeCount !== undefined ? cell.firstHalfWakeCount : null,
        secondHalfWakeCount: cell.secondHalfWakeCount !== undefined ? cell.secondHalfWakeCount : null,
        hasHalfBreakdown: Boolean(cell.hasHalfBreakdown),
        wakeCountText: cell.wakeCountText,
        halfWakeCompactText: cell.halfWakeCompactText || '',
        halfWakeDetailText: cell.halfWakeDetailText || '',
        note: cell.note,
        napCount: cell.napCount,
        napText: cell.napText,
        dayFeedingText: formatDayFeeding(cell.date, dayStat)
      }
    },

    renderSleepMonth(records, context, preferredDate = '') {
      const calendar = sleepLog.buildSleepCalendarMonth(records, context.month, context.today)
      const showTrend = context.month === context.latestNightMonth || context.month === context.currentMonth
      const trend = showTrend ? sleepLog.summarizeSleepTrend(records, context.today) : emptySleepTrend()
      this._sleepRawRecords = Array.isArray(records) ? records : []
      this._sleepVisibleKey = context.key

      let targetDate = preferredDate || this.data.selectedSleepDate || ''
      const targetCell = targetDate
        ? calendar.cells.find(c => c.inMonth && !c.isFuture && c.date === targetDate)
        : null
      let chosen = targetCell || null
      if (!chosen) {
        if (context.latestNightDate) {
          chosen = calendar.cells.find(c => c.inMonth && c.date === context.latestNightDate) || null
        }
        if (!chosen && calendar.nightItems.length > 0) {
          chosen = calendar.cells.find(c => c.inMonth && c.date === calendar.nightItems[0].date) || null
        }
        if (!chosen && context.month === context.currentMonth) {
          chosen = calendar.cells.find(c => c.inMonth && c.date === context.today) || null
        }
      }
      targetDate = chosen ? chosen.date : ''

      this.setData({
        sleepMonth: calendar.month,
        sleepMonthLabel: calendar.monthLabel,
        sleepCurrentMonth: context.currentMonth,
        sleepLatestNightMonth: context.latestNightMonth,
        sleepToday: context.today,
        sleepCalendarCells: calendar.cells,
        sleepSummary: calendar.summary,
        sleepNightItems: calendar.nightItems,
        sleepTrend: trend,
        selectedSleepDate: targetDate,
        selectedSleepDay: this.buildSelectedSleepDay(chosen)
      })
    },

    loadSleepFeedingContext(familyCode, today, revalidate = false) {
      if (!familyCode) return
      const feedKey = `${familyCode}:${today}`
      const applyRows = rows => {
        if (!Array.isArray(rows)) return
        const map = new Map()
        rows.forEach(row => { if (row && row.date) map.set(row.date, row) })
        this._sleepFeedByDate = map
        this._sleepFeedKey = feedKey
        if (this._statsActive !== false && this.data.statsSection === 'sleep' && this.data.selectedSleepDate) {
          const cell = (this.data.sleepCalendarCells || []).find(c => c.inMonth && c.date === this.data.selectedSleepDate)
          if (cell) this.setData({ selectedSleepDay: this.buildSelectedSleepDay(cell) })
        }
      }
      if (this._sleepFeedFamily !== familyCode) {
        this._sleepFeedByDate = null
        this._sleepFeedKey = ''
        this._sleepFeedFamily = familyCode
      }
      const allKey = pageSnapshot.key({ operation: 'getStats', familyCode, range: 'all', cutoffDate: today })
      const cached = pageSnapshot.read('stats', allKey)
      if (Array.isArray(cached) && cached.length > 0) {
        applyRows(cached)
        if (!revalidate) return
      } else if (!revalidate && this._sleepFeedKey === feedKey && this._sleepFeedByDate && Array.isArray(cached)) {
        return
      }
      pageSnapshot.fetch('stats', allKey, () => wx.cloud.callFunction({
        name: 'getStats',
        data: { familyCode, range: 'all' }
      }).then(({ result }) => {
        if (!result || !result.success || !Array.isArray(result.dailyStats)) {
          throw new Error((result && result.error) || 'invalid feeding stats')
        }
        return result.dailyStats
      })).then(rows => {
        if (this._statsActive === false || this._sleepFeedFamily !== familyCode) return
        if ((wx.getStorageSync('familyCode') || '') !== familyCode || dateUtil.todayStr() !== today) return
        pageSnapshot.write('stats', allKey, rows)
        applyRows(rows)
      }).catch(() => {
        // 前日喂养联动为辅助信息，失败时静默降级，不影响睡眠月历展示。
      })
    },

    loadSleepStats(monthOverride, preferredDate = '', revalidateFeeding = false) {
      if (this._statsActive === false) return Promise.resolve()
      const context = this.sleepStatsContext(monthOverride)
      const seq = (this._sleepStatsSeq || 0) + 1
      this._sleepStatsSeq = seq
      this.setData({
        sleepMonth: context.month,
        sleepMonthLabel: sleepLog.getMonthBounds(context.month, context.today).label,
        sleepCurrentMonth: context.currentMonth,
        sleepLatestNightMonth: context.latestNightMonth,
        sleepToday: context.today,
        sleepLoadError: ''
      })

      if (!context.familyCode) {
        this._sleepFeedByDate = null
        this._sleepFeedKey = ''
        this._sleepFeedFamily = ''
        this.renderSleepMonth([], { ...context, key: '' }, '')
        this.setData({ sleepLoading: false })
        wx.showToast({ title: '缺少家庭码', icon: 'none' })
        return Promise.resolve()
      }

      this.loadSleepFeedingContext(context.familyCode, context.today, revalidateFeeding)

      const cached = pageSnapshot.read('sleep', context.key)
      if (Array.isArray(cached)) {
        this.renderSleepMonth(cached, context, preferredDate)
      } else if (this._sleepVisibleKey !== context.key) {
        this.renderSleepMonth([], { ...context, key: '' }, preferredDate)
      }

      const showInlineLoading = this._sleepVisibleKey !== context.key
      if (showInlineLoading) this.setData({ sleepLoading: true })

      const bounds = sleepLog.getMonthBounds(context.month, context.today)
      let queryStart = bounds.startDate
      // 月末当晚的夜间记录存在次月 1 日的 startDate 下，查询上界需多取 1 天。
      let queryEndExclusive = shiftDateStr(bounds.endDateExclusive, 1) || bounds.endDateExclusive
      if (context.month === context.latestNightMonth || context.month === context.currentMonth) {
        const trendStart = shiftDateStr(context.today, -13)
        if (trendStart && trendStart < queryStart) queryStart = trendStart
        const tomorrow = shiftDateStr(context.today, 1)
        if (tomorrow && tomorrow > queryEndExclusive) queryEndExclusive = tomorrow
      }

      return pageSnapshot.fetch('sleep', context.key, () => requestSleepRecords({
        familyCode: context.familyCode,
        startDate: queryStart,
        endDateExclusive: queryEndExclusive
      })).then(records => {
        if (!this.isCurrentSleepStats(context, seq)) return
        this.renderSleepMonth(records, context, preferredDate)
        pageSnapshot.write('sleep', context.key, records)
      }).catch(err => {
        if (!this.isCurrentSleepStats(context, seq)) return
        console.error(err)
        const cachedHint = this._sleepVisibleKey === context.key ? '，以下为上次结果' : ''
        this.setData({ sleepLoadError: sleepStatsErrorText(err) + cachedHint })
      }).finally(() => {
        if (this._statsActive === false || this._sleepStatsSeq !== seq) return
        if (this.data.sleepLoading) this.setData({ sleepLoading: false })
        if (this.data.statsSection === 'sleep' && this.sleepStatsContext(context.month).key !== context.key) {
          return this.loadSleepStats(context.month)
        }
      })
    },

    retrySleepStats() {
      return this.loadSleepStats(this.data.sleepMonth, '', true)
    },

    prevSleepMonth() {
      const today = dateUtil.todayStr()
      const next = sleepLog.shiftMonth(this.data.sleepMonth || today.slice(0, 7), -1, today)
      return this.loadSleepStats(next)
    },

    nextSleepMonth() {
      const today = dateUtil.todayStr()
      const currentMonth = today.slice(0, 7)
      const base = this.data.sleepMonth || currentMonth
      if (base >= currentMonth) return
      const next = sleepLog.shiftMonth(base, 1, today)
      if (next > currentMonth) return
      return this.loadSleepStats(next)
    },

    onSleepMonthPick(e) {
      const picked = String((e && e.detail && e.detail.value) || '').slice(0, 7)
      if (!/^\d{4}-\d{2}$/.test(picked)) return
      const today = dateUtil.todayStr()
      const currentMonth = today.slice(0, 7)
      const bounded = picked > currentMonth ? currentMonth : picked
      if (bounded === this.data.sleepMonth && this.data.sleepToday === today && !this.data.sleepLoadError) return
      return this.loadSleepStats(bounded)
    },

    goSleepTodayMonth() {
      const today = dateUtil.todayStr()
      const latestNightDate = shiftDateStr(today, -1) || today
      const targetMonth = latestNightDate.slice(0, 7)
      if (this.data.sleepMonth === targetMonth && this.data.sleepToday === today && !this.data.sleepLoadError) {
        const cell = (this.data.sleepCalendarCells || []).find(c => c.inMonth && c.date === latestNightDate)
        if (cell) {
          this.setData({
            selectedSleepDate: latestNightDate,
            selectedSleepDay: this.buildSelectedSleepDay(cell)
          })
        }
        return
      }
      return this.loadSleepStats(targetMonth, latestNightDate)
    },

    onSleepDayTap(e) {
      const date = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.date
      if (!date) return
      const cell = (this.data.sleepCalendarCells || []).find(c => c.inMonth && !c.isFuture && c.date === date)
      if (!cell) return
      this.setData({
        selectedSleepDate: date,
        selectedSleepDay: this.buildSelectedSleepDay(cell)
      })
    },

    toggleSleepDetail() {
      this.setData({ sleepShowDetail: !this.data.sleepShowDetail })
    },

    goSleepPage() {
      wx.navigateTo({ url: '/pages/sleep/sleep' })
    },

    goSleepForDate(e) {
      const ds = (e && e.currentTarget && e.currentTarget.dataset) || {}
      const today = dateUtil.todayStr()
      let wakeDate = ds.wakeDate || ''
      if (!wakeDate) {
        const nightDate = ds.date || this.data.selectedSleepDate || ''
        wakeDate = nightDate ? shiftDateStr(nightDate, 1) : ''
      }
      if (wakeDate && today && wakeDate > today) wakeDate = today
      const url = wakeDate ? `/pages/sleep/sleep?date=${encodeURIComponent(wakeDate)}` : '/pages/sleep/sleep'
      wx.navigateTo({ url })
    }
  }
}

module.exports = {
  emptySleepSummary,
  emptySleepTrend,
  formatDayFeeding,
  createSleepStatsMethods
}

const { withChartCanvas } = require('../../utils/chartCanvas.js')
const dateUtil = require('../../utils/date.js')
const pageSnapshot = require('../../utils/pageSnapshot.js')
const sleepLog = require('../../utils/sleepLog.js')
const { mergePageModules } = require('../../utils/mergePageModules.js')
const { emptySleepSummary, emptySleepTrend, createSleepStatsMethods } = require('./sleepStats.js')
const { createFeedingChartMethods } = require('./feedingChart.js')

const sleepStatsMethods = createSleepStatsMethods({ dateUtil, pageSnapshot, sleepLog })
const feedingChartMethods = createFeedingChartMethods({ withChartCanvas })

function validDailyStats(rows) {
  return Array.isArray(rows) && rows.every(row => row && typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date))
}

async function requestStats({ familyCode, range }) {
  // 在共享请求内部设期限，超时后重新进入页面或点重试才能发起新的读取。
  let timer
  try {
    const { result } = await Promise.race([
      wx.cloud.callFunction({ name: 'getStats', data: { familyCode, range } }),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('getStats timeout')), 15000)
      })
    ])
    if (!result || !result.success || !validDailyStats(result.dailyStats)) {
      throw new Error((result && result.error) || 'invalid stats response')
    }
    return result.dailyStats
  } finally {
    clearTimeout(timer)
  }
}

function statsErrorText(err) {
  const message = String(err && (err.errMsg || err.message) || err)
  if (/timeout|timed out|超时/i.test(message)) return '统计加载超时'
  if ((err && Number(err.errCode) === -504002) || /-504002|code exit unexpected/.test(message)) {
    return '统计云函数执行失败（-504002）'
  }
  return '暂时无法加载统计'
}

Page(mergePageModules('stats', sleepStatsMethods, feedingChartMethods, {
  data: {
    statsSection: 'feeding',
    range: '7',
    loadError: '',
    showStats: false,
    sleepMonth: '',
    sleepMonthLabel: '',
    sleepCurrentMonth: '',
    sleepLatestNightMonth: '',
    sleepToday: '',
    sleepLoading: false,
    sleepLoadError: '',
    sleepShowDetail: false,
    sleepWeekdays: sleepLog.WEEKDAY_LABELS,
    sleepCalendarCells: [],
    sleepSummary: emptySleepSummary(),
    sleepNightItems: [],
    sleepTrend: emptySleepTrend(),
    selectedSleepDate: '',
    selectedSleepDay: null,
    stats: {
      totalCount: 0,
      totalMilk: 0,
      totalWaterMl: 0,
      totalBreast: 0,
      totalStool: 0,
      totalSolid: 0,
      totalSolidGrams: 0,
      ratio: '0%'
    },
    avgStats: {
      days: 0,
      milk: 0,
      breast: 0,
      formula: 0
    },
    extraAvgStats: {
      waterDays: 0,
      waterMl: 0,
      solidDays: 0,
      solidGrams: 0
    },
    chartHasData: false,
    hasChartWater: false,
    chartMetric: 'all',
    displayDailyStats: [],
    viewMode: 'chart',
    selectedMonth: '',
    monthList: [],
    canvasWidth: 345,
    canvasHeight: 260,
    selectedChartItem: null,
    chartHitAreas: [],
    pixelRatio: 1
  },

  onLoad() {
    const sys = wx.getSystemInfoSync()
    this.setData({
      canvasWidth: sys.windowWidth - 30,
      canvasHeight: 260,
      pixelRatio: sys.pixelRatio || 1
    })
  },

  onShow() {
    this._statsActive = true
    let initialSection = ''
    let initialSleepMonth = ''
    if (typeof getApp === 'function') {
      const app = getApp()
      if (app && app.globalData && app.globalData.statsInitialSection) {
        initialSection = app.globalData.statsInitialSection
        initialSleepMonth = app.globalData.statsInitialSleepMonth || ''
        app.globalData.statsInitialSection = ''
        app.globalData.statsInitialSleepMonth = ''
      }
    }
    if (initialSection === 'sleep') {
      if (this._statsLoading) {
        wx.hideLoading()
        this._statsLoading = false
      }
      this.setData({ statsSection: 'sleep' })
      return this.loadSleepStats(initialSleepMonth || undefined, '', true)
    }
    if (this.data.statsSection === 'sleep') {
      return this.loadSleepStats(undefined, '', true)
    }
    return this.loadStats()
  },

  onHide() {
    this._statsActive = false
    this._statsSeq = (this._statsSeq || 0) + 1
    this._sleepStatsSeq = (this._sleepStatsSeq || 0) + 1
    this._chartDrawSeq = (this._chartDrawSeq || 0) + 1
    this.resetChartTouch()
    if (this._statsLoading) wx.hideLoading()
    this._statsLoading = false
  },

  onUnload() {
    this.onHide()
  },

  switchStatsSection(e) {
    const section = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.section
    if ((section !== 'feeding' && section !== 'sleep') || section === this.data.statsSection) return
    if (section === 'sleep') {
      this._statsSeq = (this._statsSeq || 0) + 1
      this._chartDrawSeq = (this._chartDrawSeq || 0) + 1
      if (this._statsLoading) {
        wx.hideLoading()
        this._statsLoading = false
      }
      this.setData({ statsSection: 'sleep' })
      return this.loadSleepStats(undefined, '', true)
    }
    this._sleepStatsSeq = (this._sleepStatsSeq || 0) + 1
    const context = this.statsContext()
    const hasLoadedFeeding = Boolean(context.key && this._statsVisibleKey === context.key)
    this.setData({ statsSection: 'feeding' }, () => {
      if (hasLoadedFeeding && this.data.viewMode !== 'monthList' && this.data.chartHasData && this._statsActive !== false) {
        this.drawChart(this._dailyStats)
      }
    })
    return this.loadStats()
  },

  switchRange(e) {
    const range = e.currentTarget.dataset.range
    if (range === this.data.range && !this.data.loadError && this.statsContext().key === this._requestedStatsKey) return
    this.setData({ range })
    return this.loadStats()
  },

  switchChartMetric(e) {
    const metric = e.currentTarget.dataset.metric
    if (metric !== 'all' && metric !== 'water') return
    if (metric === 'water' && !this.data.hasChartWater) return
    if (metric === this.data.chartMetric) return
    this.setData({ chartMetric: metric }, () => {
      if (this._statsActive !== false && this.data.chartHasData) this.drawChart(this._dailyStats)
    })
  },

  statsContext() {
    const familyCode = wx.getStorageSync('familyCode')
    const range = this.data.range
    const key = familyCode ? pageSnapshot.key({ operation: 'getStats', familyCode, range, cutoffDate: dateUtil.todayStr() }) : ''
    return { familyCode, range, key }
  },

  isCurrentStats(context, seq) {
    return this._statsActive !== false && this._statsSeq === seq && this.statsContext().key === context.key
  },

  loadStats() {
    if (this._statsActive === false) return Promise.resolve()
    const context = this.statsContext()
    this._requestedStatsKey = context.key
    const seq = (this._statsSeq || 0) + 1
    this._statsSeq = seq
    this.setData({ loadError: '' })
    if (!context.familyCode) {
      this.renderStats([], '')
      if (this._statsLoading) wx.hideLoading()
      this._statsLoading = false
      wx.showToast({ title: '缺少家庭码', icon: 'none' })
      return Promise.resolve()
    }

    const cached = pageSnapshot.read('stats', context.key)
    if (validDailyStats(cached)) this.renderStats(cached, context.key)
    else if (this._statsVisibleKey !== context.key) this.renderStats([], '')

    if (this._statsVisibleKey !== context.key) {
      this._statsLoading = true
      wx.showLoading({ title: '加载中...' })
    } else if (this._statsLoading) {
      wx.hideLoading()
      this._statsLoading = false
    }

    return pageSnapshot.fetch('stats', context.key, () => requestStats(context)).then(dailyStats => {
      if (!this.isCurrentStats(context, seq)) return
      this.renderStats(dailyStats, context.key)
      pageSnapshot.write('stats', context.key, dailyStats)
    }).catch(err => {
      if (!this.isCurrentStats(context, seq)) return
      console.error(err)
      const cachedHint = this._statsVisibleKey === context.key ? '，以下为上次结果' : ''
      this.setData({ loadError: statsErrorText(err) + cachedHint })
    }).finally(() => {
      if (this._statsActive === false || this._statsSeq !== seq) return
      if (this._statsLoading) wx.hideLoading()
      this._statsLoading = false
      // 请求跨过北京时间零点时，旧结果已丢弃，立即补读新一天的统计。
      if (this.statsContext().key !== context.key) return this.loadStats()
    })
  },

  renderStats(rows, key) {
    const dailyStats = this.normalizeDailyStats(rows)
    const isAll = this.data.range === 'all'
    const hasChartWater = !isAll && dailyStats.some(item => (item.waterMl || 0) > 0)
    const chartMetric = hasChartWater && this.data.chartMetric === 'water' ? 'water' : 'all'
    this._allDailyStats = dailyStats
    this._dailyStats = isAll ? [] : dailyStats
    this._statsVisibleKey = key
    this.resetChartTouch()
    const seq = this._statsSeq
    this.setData({
      showStats: !!key,
      stats: this.calculateStatsFromDaily(dailyStats),
      avgStats: this.calculateAverageStats(dailyStats),
      extraAvgStats: this.calculateExtraAverageStats(dailyStats),
      chartHasData: !isAll && dailyStats.length > 0,
      hasChartWater,
      chartMetric,
      displayDailyStats: isAll ? [] : dailyStats,
      monthList: isAll ? this.generateMonthList(dailyStats) : [],
      viewMode: isAll ? 'monthList' : 'chart',
      selectedMonth: '',
      selectedChartItem: null,
      chartHitAreas: []
    }, () => {
      if (!isAll && this._statsActive !== false && this._statsSeq === seq && this._statsVisibleKey === key) this.drawChart(dailyStats)
    })
  },

  calculateStatsFromDaily(dailyStats) {
    const totalCount = dailyStats.reduce((sum, item) => sum + this.getFeedingCount(item), 0)
    const totalMilk = dailyStats.reduce((sum, item) => sum + (item.total || 0), 0)
    const totalWaterMl = dailyStats.reduce((sum, item) => sum + (item.waterMl || 0), 0)
    const totalBreast = dailyStats.reduce((sum, item) => sum + (item.breast || 0), 0)
    const totalStool = dailyStats.reduce((sum, item) => sum + this.getStoolCount(item), 0)
    const totalSolid = dailyStats.reduce((sum, item) => sum + (item.solidCount || 0), 0)
    const totalSolidGrams = dailyStats.reduce((sum, item) => sum + (item.solidGrams || 0), 0)
    const ratio = totalMilk === 0 ? '0%' : (totalBreast / totalMilk * 100).toFixed(1) + '%'
    return { totalCount, totalMilk, totalWaterMl, totalBreast, totalStool, totalSolid, totalSolidGrams, ratio }
  },

  normalizeDailyStats(dailyStats) {
    return dailyStats.map(item => {
      const feedingCount = this.getFeedingCount(item)
      const stoolCount = this.getStoolCount(item)
      return {
        ...item,
        waterMl: item.waterMl || 0,
        count: feedingCount,
        feedingCount,
        stool: stoolCount,
        stoolCount
      }
    }).filter(item => this.hasDailyRecord(item))
  },

  hasDailyRecord(item) {
    return this.getFeedingCount(item) > 0 || this.getStoolCount(item) > 0 ||
      (Number(item.total) || 0) > 0 || (Number(item.solidCount) || 0) > 0 || item.waterMl > 0
  },

  getFeedingCount(item) {
    return item.feedingCount !== undefined ? item.feedingCount : (item.count || 0)
  },

  getStoolCount(item) {
    return item.stoolCount !== undefined ? item.stoolCount : (item.stool || 0)
  },

  calculateAverageStats(dailyStats) {
    const milkDays = dailyStats.filter(item => (item.total || 0) > 0).length
    const totalMilk = dailyStats.reduce((sum, item) => sum + (item.total || 0), 0)
    const totalBreast = dailyStats.reduce((sum, item) => sum + (item.breast || 0), 0)
    const totalFormula = dailyStats.reduce((sum, item) => sum + (item.formula || 0), 0)
    if (milkDays === 0) return { days: 0, milk: 0, breast: 0, formula: 0 }
    return {
      days: milkDays,
      milk: Math.round(totalMilk / milkDays),
      breast: Math.round(totalBreast / milkDays),
      formula: Math.round(totalFormula / milkDays)
    }
  },

  calculateExtraAverageStats(dailyStats) {
    const waterDays = dailyStats.filter(item => (item.waterMl || 0) > 0)
    const solidDays = dailyStats.filter(item => (item.solidGrams || 0) > 0)
    const totalWaterMl = waterDays.reduce((sum, item) => sum + (item.waterMl || 0), 0)
    const totalSolidGrams = solidDays.reduce((sum, item) => sum + (item.solidGrams || 0), 0)
    return {
      waterDays: waterDays.length,
      waterMl: waterDays.length ? Math.round(totalWaterMl / waterDays.length) : 0,
      solidDays: solidDays.length,
      solidGrams: solidDays.length ? Math.round(totalSolidGrams / solidDays.length) : 0
    }
  },

  generateMonthList(dailyStats) {
    const monthMap = {}
    dailyStats.forEach(item => {
      if (!this.hasDailyRecord(item)) return
      const month = item.date.substring(0, 7)
      if (!monthMap[month]) {
        monthMap[month] = { month, monthLabel: this.formatMonthLabel(month), count: 0, breast: 0, formula: 0, total: 0, waterMl: 0, stool: 0, solid: 0, solidGrams: 0, days: 0 }
      }
      monthMap[month].solid += item.solidCount || 0
      monthMap[month].solidGrams += item.solidGrams || 0
      monthMap[month].count += this.getFeedingCount(item)
      monthMap[month].breast += item.breast
      monthMap[month].formula += item.formula
      monthMap[month].total += item.total
      monthMap[month].waterMl += item.waterMl || 0
      monthMap[month].stool += this.getStoolCount(item)
      monthMap[month].days += 1
    })
    const list = Object.values(monthMap).sort((a, b) => b.month.localeCompare(a.month))
    list.forEach(m => {
      m.ratio = m.total === 0 ? '0%' : (m.breast / m.total * 100).toFixed(1) + '%'
    })
    return list
  },

  formatMonthLabel(monthStr) {
    const parts = monthStr.split('-')
    if (parts.length === 2) {
      return `${parts[0]}年${parseInt(parts[1])}月`
    }
    return monthStr
  },

  onMonthTap(e) {
    const month = e.currentTarget.dataset.month
    const monthData = (this._allDailyStats || [])
      .filter(d => d.date.startsWith(month))
      .filter(d => this.hasDailyRecord(d))
      .sort((a, b) => a.date.localeCompare(b.date))
    this._dailyStats = monthData
    this._chartDrawSeq = (this._chartDrawSeq || 0) + 1
    this.resetChartTouch()
    const hasChartWater = monthData.some(item => (item.waterMl || 0) > 0)
    const chartMetric = hasChartWater && this.data.chartMetric === 'water' ? 'water' : 'all'
    this.setData({
      selectedMonth: this.formatMonthLabel(month),
      viewMode: 'monthDetail',
      stats: this.calculateStatsFromDaily(monthData),
      avgStats: this.calculateAverageStats(monthData),
      extraAvgStats: this.calculateExtraAverageStats(monthData),
      chartHasData: monthData.length > 0,
      hasChartWater,
      chartMetric,
      displayDailyStats: monthData,
      selectedChartItem: null,
      chartHitAreas: []
    }, () => this.drawChart(monthData))
  },

  backToMonthList() {
    this._dailyStats = []
    this._chartDrawSeq = (this._chartDrawSeq || 0) + 1
    this.resetChartTouch()
    const dailyStats = this._allDailyStats || []
    this.setData({
      selectedMonth: '',
      viewMode: 'monthList',
      stats: this.calculateStatsFromDaily(dailyStats),
      avgStats: this.calculateAverageStats(dailyStats),
      extraAvgStats: this.calculateExtraAverageStats(dailyStats),
      chartHasData: false,
      hasChartWater: false,
      chartMetric: 'all',
      displayDailyStats: [],
      selectedChartItem: null,
      chartHitAreas: []
    })
  }
}))

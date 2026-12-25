const dateUtil = require('../../utils/date.js')
const supplementSync = require('../../utils/supplementSync.js')
const familyRecordSync = require('../../utils/familyRecordSync.js')
const feedingAudit = require('../../utils/feedingAudit.js')
const feedingReminderCache = require('../../utils/feedingReminderCache.js')
const pageSnapshot = require('../../utils/pageSnapshot.js')
const dailyReviewError = require('../../utils/dailyReviewError.js')
const sleepLog = require('../../utils/sleepLog.js')
const { recordIcons } = require('../../utils/recordIcons.js')
const recordPhotos = require('../../utils/recordPhotos.js')
const vaccineAlert = require('../../utils/vaccineAlert.js')
const healthLog = require('../../utils/healthLog.js')
const dailyCare = require('../../utils/dailyCare.js')
const { createRequestId } = require('../../utils/requestId.js')

const { emptyDailyReview, createReviewMethods } = require('./review.js')
const { createSupplementMethods } = require('./supplement.js')
const { createDailyCareMethods } = require('./dailyCare.js')
const {
  RECOMMENDATION_WINDOW_DAYS,
  RECOMMENDATION_READY_TEXT,
  formatIntervalText,
  createQuickFeedMethods
} = require('./quickFeed.js')

function toTimestamp(dateStr, timeStr) {
  return dateUtil.toBeijingTimestamp(dateStr, timeStr)
}

function mergePageModules(...modules) {
  const merged = {}
  modules.forEach(mod => {
    Object.keys(mod).forEach(key => {
      if (Object.prototype.hasOwnProperty.call(merged, key)) {
        throw new Error(`Duplicate home page property: ${key}`)
      }
      merged[key] = mod[key]
    })
  })
  return merged
}

const reviewMethods = createReviewMethods({ dateUtil, feedingAudit, pageSnapshot, dailyReviewError, sleepLog })
const supplementMethods = createSupplementMethods({ dateUtil, supplementSync, pageSnapshot })
const dailyCareMethods = createDailyCareMethods({ dateUtil, dailyCare, pageSnapshot, createRequestId })
const quickFeedMethods = createQuickFeedMethods({ dateUtil, feedingAudit, feedingReminderCache, pageSnapshot, createRequestId })

Page(mergePageModules(reviewMethods, supplementMethods, dailyCareMethods, quickFeedMethods, {
  data: {
    familyCode: '',
    todayDate: '',
    currentDate: '',
    records: [],
    quickFormula: '',
    quickWaterMl: '',
    quickRetryAt: '',
    quickSaving: false,
    // 哭声提醒已下线：入口默认关闭，恢复时改成 true
    cryAlertEnabled: false,
    cryAlertTemplateId: '',
    babyBirthDate: '',
    babyDays: 0,
    babyAgeText: '',
    babyMilestone: '',
    lastFeedingTs: 0,
    sinceLastFeedingText: '',
    feedingRecommendationText: `正在根据近 ${RECOMMENDATION_WINDOW_DAYS} 天喝奶记录计算建议`,
    feedingPeriodRecommendations: {
      daytime: { minutes: 240, sampleCount: 0, usingDefault: true },
      nighttime: { minutes: 240, sampleCount: 0, usingDefault: true }
    },
    feedingIntervalReminder: {
      visible: false,
      text: ''
    },
    dailyReview: emptyDailyReview(),
    nightWakeQuickOptions: sleepLog.NIGHT_WAKE_QUICK_OPTIONS.map(opt => ({
      ...opt,
      shortLabel: opt.count === 5 ? '5+' : opt.label
    })),
    nightNoteTags: sleepLog.NIGHT_NOTE_TAGS,
    supplementReminder: {
      visible: false,
      day: 0,
      name: '',
      nextName: '',
      taken: false,
      title: '',
      statusText: '',
      actionText: ''
    },
    vaccineAlert: {
      visible: false,
      overdueCount: 0,
      upcomingCount: 0,
      totalCount: 0,
      isOverdue: false,
      title: '',
      desc: ''
    },
    healthAlert: {
      visible: false,
      isFever: false,
      title: '',
      desc: ''
    },
    dailyCareCard: {
      visible: false,
      items: []
    },
    dailyCareSaving: false,
    todayStats: {
      count: 0,
      total: 0,
      waterCount: 0,
      waterMl: 0,
      breast: 0,
      formula: 0,
      ratio: '0%',
      stool: 0
    }
  },

  onShow() {
    this._homeActive = true
    this._photoRetryKeys = new Set()
    this._homeGeneration = (this._homeGeneration || 0) + 1
    const familyCode = wx.getStorageSync('familyCode') || 'FAMILY'
    const today = dateUtil.todayStr()
    const wasViewingToday = !this.data.currentDate || this.data.currentDate === this.data.todayDate
    const currentDate = wasViewingToday ? today : this.data.currentDate
    const dayChanged = Boolean(this.data.todayDate && this.data.todayDate !== today)
    if (familyCode !== this.data.familyCode || dayChanged) {
      this._dailyReviewRequestDate = ''
      this._dailyCareState = null
      this._dailyCareLocalAdds = []
      this._careRetries = null
      this.setData({
        dailyReview: emptyDailyReview(),
        dailyCareCard: { visible: false, items: [] },
        supplementReminder: { ...this.data.supplementReminder, visible: false, taken: false, name: '' },
        vaccineAlert: { visible: false, overdueCount: 0, upcomingCount: 0, totalCount: 0, isOverdue: false, title: '', desc: '' }
      })
      this.stopFeedingSync()
      this.stopSupplementSync()
    } else if (this.data.dailyReview.visible) {
      // 从睡眠页返回时重新核对云端状态，同一天尚未提交的选择仍保留。
      this.setData({ dailyReview: { ...this.data.dailyReview, visible: false } })
    }
    if (familyCode !== this.data.familyCode) {
      this._prevFeedingByDate = {}
      this._quickRequest = null
      this._recentHealthRecords = null
      this._dailyCareSavingOp = null
      this._dailyCareMutationRev = 0
      this.setData({
        quickRetryAt: '', quickFormula: '', quickWaterMl: '', quickSaving: false,
        healthAlert: { visible: false, isFever: false, title: '', desc: '' },
        feedingPeriodRecommendations: {
          daytime: { minutes: 240, sampleCount: 0, usingDefault: true },
          nighttime: { minutes: 240, sampleCount: 0, usingDefault: true }
        }
      })
    }

    this.setData({
      familyCode,
      todayDate: today,
      currentDate,
      dailyCareSaving: !!this._dailyCareSavingOp,
      cryAlertTemplateId: getApp().globalData.cryAlertTemplateId || ''
    })

    if (this.data.dailyCareCard.visible) {
      this.setData({ dailyCareCard: { visible: false, items: [], syncing: true } })
    }
    this.loadHomeSummary(currentDate, today)
    this.refreshBaby(today)
    this.startSinceTimer()
  },

  homeRecordsKey(date) {
    return pageSnapshot.key({ familyCode: this.data.familyCode, date })
  },

  isCurrentHomeRead(seq, familyCode, date) {
    return this._homeActive !== false && this._homeReadSeq === seq &&
      this.data.familyCode === familyCode && this.data.currentDate === date
  },

  showHomeSnapshot(date) {
    const key = this.homeRecordsKey(date)
    const cached = pageSnapshot.read('home', key)
    if (cached) this.applyHomeRecords(cached.records, cached.prevFeeding, date, false)
    else if (this._homeRecordsKey !== key) {
      this._homeRecordsKey = key
      this._homeRecordsSignature = ''
      this.calculateStats([], null)
    }
  },

  applyHomeRecords(records, prevFeeding, date, save = true) {
    const key = this.homeRecordsKey(date)
    const value = { records: records || [], prevFeeding: prevFeeding || null }
    if (save) pageSnapshot.write('home', key, value)
    this._prevFeedingByDate = this._prevFeedingByDate || {}
    this._prevFeedingByDate[date] = value.prevFeeding
    const signature = JSON.stringify(value)
    if (this._homeRecordsKey === key && this._homeRecordsSignature === signature) {
      this.refreshSinceLastFeeding()
      this.refreshDailyReview()
      this.loadRecordPhotos(value.records, date)
      return
    }
    this._homeRecordsKey = key
    this._homeRecordsSignature = signature
    this.calculateStats(value.records, value.prevFeeding)
    this.loadRecordPhotos(value.records, date)
  },

  loadRecordPhotos(records, date, refresh = false) {
    const familyCode = this.data.familyCode
    const generation = this._homeGeneration
    return recordPhotos.resolveRecordPhotos(records, familyCode, refresh).then(() => {
      if (this._homeActive === false || this._homeGeneration !== generation ||
          this.data.familyCode !== familyCode || this.data.currentDate !== date) return
      let changed = false
      const next = this.data.records.map(record => {
        const imageUrls = recordPhotos.displayUrls(record.images, familyCode)
        if (JSON.stringify(imageUrls) === JSON.stringify(record.imageUrls)) return record
        changed = true
        return { ...record, imageUrls }
      })
      if (changed) this.setData({ records: next })
    }).catch(err => console.error(err))
  },

  // 今日记录不等待近十日建议扫描；快照先显示，云端始终重新校验。
  loadHomeSummary(date, today) {
    const familyCode = this.data.familyCode
    const seq = this._homeReadSeq = (this._homeReadSeq || 0) + 1
    const reminder = dateUtil.supplementReminder(wx.getStorageSync('babyBirthDate') || '', today)
    const supplementName = (date === today && reminder.name) ? reminder.name : ''
    const reviewDate = feedingAudit.getPreviousDayReviewDate(today) || ''
    const vaccineAlertUntil = today ? dateUtil.addDays(today, vaccineAlert.ALERT_WINDOW_DAYS) : ''
    const recentHealthSince = today ? dateUtil.addDays(today, -1) : ''
    const dailyCareDate = today || ''
    const dailyCareRev = this._dailyCareMutationRev || 0

    const cacheKey = feedingReminderCache.getKey(familyCode, today)
    const cachedRecommendation = wx.getStorageSync(cacheKey)
    const hasRecommendationCache = !!(cachedRecommendation && cachedRecommendation.daytime && cachedRecommendation.nighttime)
    if (hasRecommendationCache) {
      this.setData({
        feedingPeriodRecommendations: cachedRecommendation,
        feedingRecommendationText: RECOMMENDATION_READY_TEXT
      }, () => this.refreshSinceLastFeeding())
    }

    if (reviewDate) {
      this._dailyReviewRequestDate = reviewDate
      this._dailyReviewSummarySeq = seq
    }
    this._suppressSupplementFetch = !!supplementName
    this.showHomeSnapshot(date)

    if (!hasRecommendationCache) this.loadFeedingReminderRecommendation()
    const fallback = () => {
      if (!this.isCurrentHomeRead(seq, familyCode, date)) return
      this.markCareUnavailable()
      if (this._dailyReviewRequestDate === reviewDate) this._dailyReviewRequestDate = ''
      this._dailyReviewSummarySeq = 0
      this._suppressSupplementFetch = false
      const pending = this.fetchRecords(date)
      if (supplementName) this.fetchSupplementTaken(reminder, today)
      return pending
    }
    if (this._homeSummaryUnavailable) return fallback()
    const pendingKey = pageSnapshot.key({ operation: 'homeSummary', familyCode, date, reviewDate, supplementName, vaccineAlertUntil, recentHealthSince, dailyCareDate })
    return pageSnapshot.fetch('home', pendingKey, () => wx.cloud.callFunction({
      name: 'homeSummary',
      data: {
        familyCode,
        date,
        reviewDate,
        supplementName,
        recommendation: null,
        ...(vaccineAlertUntil ? { vaccineAlertUntil } : {}),
        ...(recentHealthSince ? { recentHealthSince } : {}),
        ...(dailyCareDate ? { dailyCareDate } : {})
      }
    })).then(res => {
      if (!this.isCurrentHomeRead(seq, familyCode, date)) return
      const result = res.result
      if (!result || !result.success) throw new Error((result && result.error) || 'homeSummary failed')

      if (this.data.currentDate === date) {
        this.applyHomeRecords(result.records || [], result.prevFeeding || null, date)
        this.startFeedingSync(familyCode, date)
      }

      if (result.recommendationRecords) {
        const recommendations = feedingAudit.recommendReminderByPeriod(result.recommendationRecords)
        wx.setStorageSync(cacheKey, recommendations)
        this.setData({
          feedingPeriodRecommendations: recommendations,
          feedingRecommendationText: RECOMMENDATION_READY_TEXT
        }, () => this.refreshSinceLastFeeding())
      }

      const currentReminder = dateUtil.supplementReminder(wx.getStorageSync('babyBirthDate') || '', today)
      if (supplementName && result.supplementTaken !== null &&
        this.data.todayDate === today && this.data.currentDate === today &&
        currentReminder.name === supplementName) {
        this.applySupplementReminder(currentReminder, !!result.supplementTaken)
      }

      if (vaccineAlertUntil && Array.isArray(result.upcomingVaccines) && this.data.todayDate === today) {
        this.setData({ vaccineAlert: vaccineAlert.buildVaccineAlert(result.upcomingVaccines, today) })
      }

      if (recentHealthSince && Array.isArray(result.recentHealthRecords) && this.data.todayDate === today) {
        this._recentHealthRecords = result.recentHealthRecords
        this.setData({ healthAlert: healthLog.buildRecentHealthBanner(result.recentHealthRecords) })
      }

      if (dailyCareDate && this.data.todayDate === today) {
        this.applyHomeDailyCare(result.dailyCare, today, dailyCareRev)
      }

      if (reviewDate && result.review &&
        feedingAudit.getPreviousDayReviewDate(this.data.todayDate) === reviewDate) {
        this._dailyReviewSummarySeq = 0
        if (result.review.confirmed) this.setData({ dailyReview: emptyDailyReview() })
        else this.showDailyReview(reviewDate, result.review.records || [])
      }
    }).catch(err => {
      if (!this.isCurrentHomeRead(seq, familyCode, date)) return
      console.error(err)
      const message = String(err.code || '') + ' ' + String(err.errMsg || err.message || '')
      if (/FUNCTION_NOT_FOUND|function(?:name)?[^\r\n]*(?:not[ _-]*(?:found|exist)|does not exist)|云函数[^\r\n]*(?:不存在|未部署)/i.test(message)) this._homeSummaryUnavailable = true
      return fallback()
    })
  },

  onHide() {
    this._homeActive = false
    this._homeGeneration = (this._homeGeneration || 0) + 1
    this._homeReadSeq = (this._homeReadSeq || 0) + 1
    this._dailyReviewRequestDate = ''
    this._dailyReviewSummarySeq = 0
    if (this._quickLoading) {
      this._quickLoading = false
      wx.hideLoading()
    }
    this.stopSinceTimer()
    this.stopSupplementSync()
    this.stopFeedingSync()
  },

  onUnload() {
    this.onHide()
  },

  startSinceTimer() {
    this.stopSinceTimer()
    this._sinceTimer = setInterval(() => {
      const today = dateUtil.todayStr()
      if (this._homeActive !== false && this.data.todayDate && today !== this.data.todayDate) {
        this.onShow()
        return
      }
      this.refreshSinceLastFeeding()
      if (Array.isArray(this._recentHealthRecords)) {
        this.setData({ healthAlert: healthLog.buildRecentHealthBanner(this._recentHealthRecords) })
      }
    }, 60000)
  },

  stopSinceTimer() {
    if (this._sinceTimer) {
      clearInterval(this._sinceTimer)
      this._sinceTimer = null
    }
  },

  refreshBaby(today) {
    const birth = wx.getStorageSync('babyBirthDate') || ''
    if (!birth) {
      this.setData({ babyBirthDate: '', babyDays: 0, babyAgeText: '', babyMilestone: '' }, () => {
        this.refreshSupplementReminder()
      })
      return
    }
    const days = dateUtil.daysBetween(birth, today)
    this.setData({
      babyBirthDate: birth,
      babyDays: days,
      babyAgeText: dateUtil.ageText(birth, today),
      babyMilestone: dateUtil.milestone(days)
    }, () => {
      this.refreshSupplementReminder()
    })
  },

  onBirthDateChange(e) {
    const date = e.detail.value
    wx.setStorageSync('babyBirthDate', date)
    this.refreshBaby(this.data.todayDate)
  },

  switchToDate(date) {
    if (!date || date === this.data.currentDate) return
    if (this.data.todayDate && date > this.data.todayDate) return
    this.stopFeedingSync()
    this.setData({ currentDate: date }, () => {
      this.refreshSupplementReminder()
    })
    this.fetchRecords(date)
  },

  bindDateChange(e) {
    this.switchToDate(e.detail.value)
  },

  prevDay() {
    if (!this.data.currentDate) return
    this.switchToDate(dateUtil.addDays(this.data.currentDate, -1))
  },

  nextDay() {
    if (!this.data.currentDate || !this.data.todayDate || this.data.currentDate >= this.data.todayDate) return
    this.switchToDate(dateUtil.addDays(this.data.currentDate, 1))
  },

  goToday() {
    this.switchToDate(this.data.todayDate)
  },

  goVaccine() {
    wx.switchTab({ url: '/pages/vaccine/vaccine' })
  },

  fetchRecords(date) {
    // 翻日会令上一轮首页汇总失效，回到今天时接续读取，避免打卡卡片一直等待。
    if (date === this.data.todayDate && this.data.dailyCareCard.syncing) {
      return this.loadHomeSummary(date, date)
    }
    if (this._dailyReviewSummarySeq) {
      this._dailyReviewRequestDate = ''
      this._dailyReviewSummarySeq = 0
    }
    const familyCode = this.data.familyCode
    const seq = this._homeReadSeq = (this._homeReadSeq || 0) + 1
    this.showHomeSnapshot(date)
    const key = pageSnapshot.key({ operation: 'getRecords', familyCode, date })
    return pageSnapshot.fetch('home', key, () => wx.cloud.callFunction({
      name: 'getRecords',
      data: {
        familyCode,
        date
      }
    })).then(res => {
      if (!this.isCurrentHomeRead(seq, familyCode, date)) return
      if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'getRecords failed')
      const records = res.result.data || []
      const prevFeeding = res.result.prevFeeding || null
      this.applyHomeRecords(records, prevFeeding, date)
      this.startFeedingSync(familyCode, date)
    }).catch(err => {
      if (!this.isCurrentHomeRead(seq, familyCode, date)) return
      console.error(err)
      wx.showToast({ title: '获取记录失败', icon: 'none' })
    })
  },

  startFeedingSync(familyCode, date) {
    if (this._homeActive === false) return
    if (!familyRecordSync.shouldSyncFamilyRecords({ familyCode }) || !date) {
      this.stopFeedingSync()
      return
    }

    const key = familyRecordSync.getFamilySyncKey({ familyCode, date })
    if (this._feedingSyncKey === key) return

    this.stopFeedingSync()
    this._feedingSyncKey = key
    const generation = this._homeGeneration
    try {
      if (!wx.cloud || !wx.cloud.database) return
      const db = wx.cloud.database()
      const watcher = db.collection('feeding_records')
        .where({ familyCode, date })
        .orderBy('time', 'asc')
        .orderBy('_id', 'asc')
        .watch({
          onChange: snapshot => {
            if (this._homeActive === false || generation !== this._homeGeneration || this._feedingSyncKey !== key) return
            const prevFeeding = this._prevFeedingByDate && this._prevFeedingByDate[date]
              ? this._prevFeedingByDate[date]
              : null
            this.applyHomeRecords(familyRecordSync.recordsFromWatchSnapshot(snapshot), prevFeeding, date)
          },
          onError: err => {
            console.error(err)
            if (this._feedingSyncKey === key) this._feedingSyncKey = ''
            if (this._feedingWatcher === watcher) {
              this._feedingWatcher = null
              Promise.resolve(watcher.close()).catch(() => {})
            }
          }
        })
      this._feedingWatcher = watcher
    } catch (err) {
      if (this._feedingSyncKey === key) this._feedingSyncKey = ''
      console.error(err)
    }
  },

  stopFeedingSync() {
    this._feedingSyncKey = ''
    if (this._feedingWatcher) {
      const watcher = this._feedingWatcher
      this._feedingWatcher = null
      Promise.resolve(watcher.close()).catch(() => {})
    }
  },

  calculateStats(records, prevFeeding) {
    let breast = 0
    let formula = 0
    let waterMl = 0
    let waterCount = 0
    let stool = 0
    let count = 0
    const now = dateUtil.nowBeijingTimestamp()
    let chainTs = prevFeeding ? toTimestamp(prevFeeding.date, prevFeeding.time) : null
    let mostRecentPastTs = (chainTs !== null && chainTs <= now) ? chainTs : 0

    const enriched = records.map(r => {
      const breastMilk = r.breastMilk || 0
      const formulaMilk = r.formula || 0
      breast += breastMilk
      formula += formulaMilk
      const isFeeding = breastMilk + formulaMilk > 0
      if (isFeeding) count += 1
      if (Number.isSafeInteger(r.waterMl) && r.waterMl > 0) {
        waterMl += r.waterMl
        waterCount += 1
      }
      if (r.stool) stool += 1

      let intervalText = ''
      if (isFeeding) {
        const curTs = toTimestamp(r.date, r.time)
        if (chainTs !== null && curTs !== null) {
          intervalText = formatIntervalText(Math.floor((curTs - chainTs) / 60000))
        }
        if (curTs !== null) {
          chainTs = curTs
          if (curTs <= now) mostRecentPastTs = curTs
        }
      }
      const quantities = []
      if (isFeeding) quantities.push((breastMilk + formulaMilk) + 'ml')
      if (r.solidFood && r.solidFoodGrams > 0) quantities.push(r.solidFoodGrams + '克')
      return Object.assign({}, r, {
        intervalText,
        icons: recordIcons(r),
        images: Array.isArray(r.images) ? r.images : [],
        imageUrls: recordPhotos.displayUrls(r.images, this.data.familyCode),
        quantityText: quantities.join(' · ')
      })
    })
    const total = breast + formula
    const ratio = total === 0 ? '0%' : (breast / total * 100).toFixed(1) + '%'

    this.setData({
      records: enriched,
      lastFeedingTs: mostRecentPastTs,
      todayStats: {
        count,
        total,
        waterMl,
        waterCount,
        breast,
        formula,
        ratio,
        stool
      }
    }, () => {
      this.refreshSinceLastFeeding()
      this.refreshDailyReview()
    })
  },

  goAdd() {
    wx.navigateTo({ url: '/pages/add/add' })
  },

  enableCryAlert() {
    const templateId = this.data.cryAlertTemplateId
    if (!templateId || templateId === 'YOUR_CRY_ALERT_TEMPLATE_ID') {
      wx.showToast({ title: '请先配置哭声提醒模板', icon: 'none' })
      return
    }

    wx.requestSubscribeMessage({
      tmplIds: [templateId],
      success: result => {
        if (result[templateId] !== 'accept') {
          wx.showToast({ title: '未授权哭声提醒', icon: 'none' })
          return
        }

        wx.cloud.callFunction({
          name: 'cryAlertSubscription',
          data: { action: 'grant', templateId }
        }).then(res => {
          if (res.result && res.result.success) {
            wx.showToast({ title: '哭声提醒已开启', icon: 'success' })
          } else {
            wx.showToast({ title: '提醒授权保存失败', icon: 'none' })
          }
        }).catch(err => {
          console.error(err)
          wx.showToast({ title: '提醒授权保存失败', icon: 'none' })
        })
      },
      fail: err => {
        console.error(err)
        wx.showToast({ title: '提醒授权失败', icon: 'none' })
      }
    })
  },

  goBatch() {
    wx.navigateTo({ url: '/pages/batch/batch' })
  },

  goHealth() {
    wx.navigateTo({ url: '/pages/health/health' })
  },

  goSleep() {
    wx.navigateTo({ url: '/pages/sleep/sleep' })
  },

  onRecordImageError(e) {
    if (this._homeActive === false) return
    const { id, url } = e.currentTarget.dataset
    const record = this.data.records.find(item => item._id === id && item.images.includes(url))
    if (!record) return
    const key = JSON.stringify([this.data.familyCode, id, url])
    this._photoRetryKeys = this._photoRetryKeys || new Set()
    if (this._photoRetryKeys.has(key)) return
    this._photoRetryKeys.add(key)
    return this.loadRecordPhotos([{ _id: id, images: [url] }], this.data.currentDate, true)
  },

  onRecordImageLoad(e) {
    const { id, url } = e.currentTarget.dataset
    if (this._photoRetryKeys) this._photoRetryKeys.delete(JSON.stringify([this.data.familyCode, id, url]))
  },

  async previewRecordImage(e) {
    const { id, url, urls } = e.currentTarget.dataset
    if (!url) return
    const images = Array.isArray(urls) && urls.length ? urls : [url]
    const familyCode = this.data.familyCode
    const date = this.data.currentDate
    const generation = this._homeGeneration
    try {
      await recordPhotos.resolveRecordPhotos([{ _id: id, images }], familyCode)
      if (this._homeActive === false || this._homeGeneration !== generation ||
          this.data.familyCode !== familyCode || this.data.currentDate !== date) return
      const display = recordPhotos.displayUrls(images, familyCode)
      wx.previewImage({
        current: display[images.indexOf(url)] || url,
        urls: display,
        fail: () => wx.showToast({ title: '照片加载失败，请稍后重试', icon: 'none' })
      })
    } catch (err) {
      if (this._homeActive === false || this._homeGeneration !== generation ||
          this.data.familyCode !== familyCode || this.data.currentDate !== date) return
      console.error(err)
      wx.showToast({ title: '照片加载失败，请稍后重试', icon: 'none' })
    }
  },

  goEdit(e) {
    const id = e.currentTarget.dataset.id
    wx.navigateTo({ url: '/pages/add/add?id=' + encodeURIComponent(id) })
  }
}))

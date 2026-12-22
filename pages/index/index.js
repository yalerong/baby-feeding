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
const todayStr = dateUtil.todayStr
const nowTimeStr = dateUtil.nowTimeStr

const RECOMMENDATION_WINDOW_DAYS = 10
const RECOMMENDATION_READY_TEXT = `根据过去 ${RECOMMENDATION_WINDOW_DAYS} 个完整日记录，白天与夜间分别计算`

function emptyDailyReview() {
  return { visible: false, date: '', feedingCount: 0, totalMilk: 0, closePairCount: 0 }
}

// 昨晚的评级按醒来当天保存，与当前正在查看的喂养日期无关。
async function readReviewNight(familyCode, today) {
  const { result } = await wx.cloud.callFunction({
    name: 'sleepRecord',
    data: { action: 'list', familyCode, startDate: today, endDateExclusive: dateUtil.addDays(today, 1) }
  })
  if (!result || !result.success || !Array.isArray(result.data)) throw new Error('读取睡眠评级失败')
  return sleepLog.getNightRatingForDate(result.data, today)
}

function toTimestamp(dateStr, timeStr) {
  return dateUtil.toBeijingTimestamp(dateStr, timeStr)
}

function formatIntervalText(minutes) {
  if (minutes < 0) return ''
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (m === 0) return h + ' 小时'
  return h + ' 小时 ' + m + ' 分钟'
}

Page({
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
    nightRatingOptions: sleepLog.NIGHT_RATING_OPTIONS,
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
    const today = todayStr()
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

      if (dailyCareDate && result.dailyCare && Array.isArray(result.dailyCare.todayRecords) && this.data.todayDate === today) {
        const todayRecords = Array.isArray(result.dailyCare.todayRecords) ? result.dailyCare.todayRecords.slice() : []
        const recentRecords = Array.isArray(result.dailyCare.recentRecords) ? result.dailyCare.recentRecords.slice() : []
        const localAdds = (this._dailyCareLocalAdds || []).filter(entry =>
          entry && entry.rev > dailyCareRev && entry.record && entry.record.date === today
        )
        localAdds.forEach(({ record }) => {
          if (!todayRecords.some(r => r._id === record._id)) todayRecords.push(record)
          if (!recentRecords.some(r => r._id === record._id)) recentRecords.push(record)
        })
        this._dailyCareLocalAdds = localAdds
        this._careRetries = null
        this._dailyCareState = {
          plan: result.dailyCare.plan,
          todayRecords,
          recentRecords
        }
        this.setData({
          dailyCareCard: dailyCare.buildHomeDailyCareCard({
            plan: this._dailyCareState.plan,
            todayRecords: this._dailyCareState.todayRecords,
            recentRecords: this._dailyCareState.recentRecords,
            today
          })
        })
      } else if (dailyCareDate && this.data.todayDate === today) {
        this.markCareUnavailable()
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
      const today = todayStr()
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

  refreshSinceLastFeeding() {
    if (this.data.currentDate !== this.data.todayDate || !this.data.lastFeedingTs) {
      if (this.data.sinceLastFeedingText || this.data.feedingIntervalReminder.visible) {
        this.setData({
          sinceLastFeedingText: '',
          feedingIntervalReminder: { visible: false, text: '' }
        })
      }
      return
    }
    const diff = Math.floor((dateUtil.nowBeijingTimestamp() - this.data.lastFeedingTs) / 60000)
    const period = feedingAudit.getPeriodForTimestamps(this.data.lastFeedingTs, dateUtil.nowBeijingTimestamp())
    const suggested = this.data.feedingPeriodRecommendations[period]
    const reminderMinutes = (suggested && suggested.minutes) || feedingAudit.DEFAULT_REMINDER_MINUTES
    const overdue = feedingAudit.isFeedingOverdue(diff, reminderMinutes)
    this.setData({
      sinceLastFeedingText: formatIntervalText(diff),
      feedingIntervalReminder: overdue
        ? { visible: true, text: `已达到${period === 'nighttime' ? '夜间' : '白天'} ${feedingAudit.formatReminderHours(reminderMinutes)} 提醒间隔，请确认是否需要喂奶或补记。` }
        : { visible: false, text: '' }
    })
  },

  loadFeedingReminderRecommendation() {
    const familyCode = this.data.familyCode
    const generation = this._homeGeneration
    const endDateExclusive = this.data.todayDate
    const startDate = dateUtil.addDays(endDateExclusive, -RECOMMENDATION_WINDOW_DAYS)
    const cacheKey = feedingReminderCache.getKey(this.data.familyCode, endDateExclusive)
    const cached = wx.getStorageSync(cacheKey)
    if (cached && cached.daytime && cached.nighttime) {
      this.setData({
        feedingPeriodRecommendations: cached,
        feedingRecommendationText: RECOMMENDATION_READY_TEXT
      }, () => this.refreshSinceLastFeeding())
      return
    }
    const current = () => this._homeActive !== false && generation === this._homeGeneration &&
      familyCode === this.data.familyCode && endDateExclusive === this.data.todayDate
    const pendingKey = pageSnapshot.key({ operation: 'recommendation', familyCode, startDate, endDateExclusive })
    return pageSnapshot.fetch('recommendation', pendingKey, () => wx.cloud.callFunction({
      name: 'getRecords',
      data: {
        familyCode: this.data.familyCode,
        startDate,
        endDateExclusive
      }
    })).then(res => {
      if (!current()) return
      if (!res.result || !res.result.success) throw new Error('recommendation read failed')
      const recommendations = feedingAudit.recommendReminderByPeriod((res.result && res.result.data) || [])
      wx.setStorageSync(cacheKey, recommendations)
      const data = {
        feedingPeriodRecommendations: recommendations,
        feedingRecommendationText: RECOMMENDATION_READY_TEXT
      }
      this.setData(data, () => this.refreshSinceLastFeeding())
    }).catch(err => {
      if (!current()) return
      console.error(err)
      this.setData({ feedingRecommendationText: `暂时无法计算近 ${RECOMMENDATION_WINDOW_DAYS} 天建议，暂用默认间隔` })
    })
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

  applySupplementReminder(reminder, taken) {
    this.setData({
      supplementReminder: {
        visible: true,
        day: reminder.day,
        name: reminder.name,
        nextName: reminder.nextName,
        taken,
        title: '今天该吃 ' + reminder.name,
        statusText: taken ? '已记录' : '还没记录',
        actionText: taken ? '取消已吃' : '标记已吃'
      }
    })
  },

  refreshSupplementReminder() {
    if (this.data.currentDate !== this.data.todayDate) {
      this.stopSupplementSync()
      this.setData({
        supplementReminder: {
          visible: false,
          day: 0,
          name: '',
          nextName: '',
          taken: false,
          title: '',
          statusText: '',
          actionText: ''
        }
      })
      return
    }

    const reminder = dateUtil.supplementReminder(this.data.babyBirthDate, this.data.todayDate)
    if (!reminder.name) {
      this.stopSupplementSync()
      this.setData({
        supplementReminder: {
          visible: true,
          day: 0,
          name: '',
          nextName: '',
          taken: false,
          title: 'VD/VAD 提醒',
          statusText: '设置宝宝生日后自动轮换',
          actionText: ''
        }
      })
      return
    }

    const sameReminder = this.data.supplementReminder.name === reminder.name &&
      this.data.supplementReminder.day === reminder.day
    this.applySupplementReminder(reminder, sameReminder ? this.data.supplementReminder.taken : false)

    const date = this.data.todayDate
    this.startSupplementSync(reminder, date)
    this.fetchSupplementTaken(reminder, date)
  },

  fetchSupplementTaken(reminder, date) {
    const generation = this._homeGeneration
    const familyCode = this.data.familyCode
    // 启动时聚合接口已带回补剂状态，跳过这一次单独查询
    if (this._suppressSupplementFetch) {
      this._suppressSupplementFetch = false
      return
    }
    const key = supplementSync.getSupplementSyncKey({
      familyCode: this.data.familyCode,
      date,
      name: reminder.name
    })
    const pendingKey = pageSnapshot.key({ operation: 'supplement:get', familyCode, date, name: reminder.name })
    return pageSnapshot.fetch('supplement', pendingKey, () => wx.cloud.callFunction({
      name: 'supplement',
      data: {
        action: 'get',
        familyCode: this.data.familyCode,
        date,
        name: reminder.name
      }
    })).then(res => {
      if (this._homeActive === false || generation !== this._homeGeneration || familyCode !== this.data.familyCode) return
      if (!res.result || !res.result.success) return
      if (this._supplementSyncKey && this._supplementSyncKey !== key) return
      if (this.data.todayDate !== date || this.data.supplementReminder.name !== reminder.name) return
      this.applySupplementReminder(reminder, !!res.result.taken)
    }).catch(err => {
      console.error(err)
    })
  },

  startSupplementSync(reminder, date) {
    if (this._homeActive === false) return
    const familyCode = this.data.familyCode
    if (!supplementSync.shouldSyncSupplement({
      currentDate: this.data.currentDate,
      todayDate: this.data.todayDate,
      familyCode,
      name: reminder.name
    })) {
      this.stopSupplementSync()
      return
    }

    const key = supplementSync.getSupplementSyncKey({ familyCode, date, name: reminder.name })
    if (this._supplementSyncKey === key) return

    this.stopSupplementSync()
    this._supplementSyncKey = key
    this.startSupplementWatcher(reminder, date, key)
  },

  startSupplementWatcher(reminder, date, key) {
    const generation = this._homeGeneration
    try {
      if (!wx.cloud || !wx.cloud.database) return
      const db = wx.cloud.database()
      const watcher = db.collection('supplement_records')
        .where({
          familyCode: this.data.familyCode,
          date,
          name: reminder.name
        })
        .watch({
          onChange: snapshot => {
            if (this._homeActive === false || generation !== this._homeGeneration || this._supplementSyncKey !== key) return
            this.applySupplementReminder(reminder, supplementSync.takenFromWatchSnapshot(snapshot))
          },
          onError: err => {
            console.error(err)
            if (this._supplementSyncKey === key) this._supplementSyncKey = ''
            if (this._supplementWatcher === watcher) {
              this._supplementWatcher = null
              Promise.resolve(watcher.close()).catch(() => {})
            }
          }
        })
      this._supplementWatcher = watcher
    } catch (err) {
      if (this._supplementSyncKey === key) this._supplementSyncKey = ''
      console.error(err)
    }
  },

  stopSupplementSync() {
    this._supplementSyncKey = ''
    if (this._supplementWatcher) {
      const watcher = this._supplementWatcher
      this._supplementWatcher = null
      Promise.resolve(watcher.close()).catch(() => {})
    }
  },

  toggleSupplementTaken() {
    const reminder = this.data.supplementReminder
    if (!reminder.name || this._supplementSaving) return
    const requestDate = todayStr()
    if (requestDate !== this.data.todayDate) return this.onShow()

    const familyCode = this.data.familyCode
    const generation = this._homeGeneration
    const nextTaken = !reminder.taken
    this._supplementSaving = true
    wx.cloud.callFunction({
      name: 'supplement',
      data: {
        action: 'set',
        familyCode,
        date: requestDate,
        name: reminder.name,
        taken: nextTaken
      }
    }).then(res => {
      this._supplementSaving = false
      const stillCurrent = this._homeActive !== false && this._homeGeneration === generation &&
        this.data.familyCode === familyCode && this.data.todayDate === requestDate &&
        this.data.currentDate === requestDate && this.data.supplementReminder.name === reminder.name
      if (res.result && res.result.success) {
        pageSnapshot.invalidate('supplement')
        pageSnapshot.invalidate('home')
        if (!stillCurrent) return
        this.applySupplementReminder(reminder, nextTaken)
        wx.showToast({
          title: nextTaken ? '已标记' : '已取消',
          icon: 'none'
        })
      } else if (stillCurrent) {
        wx.showToast({ title: supplementSync.operationFailureTitle(res), icon: 'none' })
      }
    }).catch(err => {
      this._supplementSaving = false
      console.error(err)
      if (this._homeActive === false || this._homeGeneration !== generation || this.data.familyCode !== familyCode) return
      wx.showToast({ title: supplementSync.operationFailureTitle(err), icon: 'none' })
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

  viewReviewDay() {
    const reviewDate = this.data.dailyReview && this.data.dailyReview.date
    if (!reviewDate) return
    this.switchToDate(reviewDate)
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
        date: date
      }
    })).then(res => {
      if (!this.isCurrentHomeRead(seq, familyCode, date)) return
      if (!res.result || !res.result.success) throw new Error('records read failed')
      const records = res.result.data || []
      const prevFeeding = res.result.prevFeeding || null
      this.applyHomeRecords(records, prevFeeding, date)
      this.startFeedingSync(this.data.familyCode, date)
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

  refreshDailyReview() {
    if (this._homeActive === false) return
    const generation = this._homeGeneration
    const familyCode = this.data.familyCode
    const current = () => this._homeActive !== false && generation === this._homeGeneration && familyCode === this.data.familyCode
    const reviewDate = feedingAudit.getPreviousDayReviewDate(this.data.todayDate)
    if (!reviewDate) {
      this.setData({ dailyReview: emptyDailyReview() })
      return
    }
    if (this._dailyReviewRequestDate === reviewDate) return
    this._dailyReviewRequestDate = reviewDate

    wx.cloud.callFunction({
      name: 'dailyReview',
      data: { action: 'get', familyCode: this.data.familyCode, date: reviewDate }
    }).then(res => {
      if (!current()) return null
      if (feedingAudit.getPreviousDayReviewDate(this.data.todayDate) !== reviewDate) return null
      if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'dailyReview failed')
      if (res.result.confirmed) {
        this.setData({ dailyReview: emptyDailyReview() })
        return null
      }
      return wx.cloud.callFunction({
        name: 'getRecords',
        data: { familyCode: this.data.familyCode, date: reviewDate }
      })
    }).then(res => {
      if (!current() || !res || feedingAudit.getPreviousDayReviewDate(this.data.todayDate) !== reviewDate) return
      if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'getRecords failed')
      this.showDailyReview(reviewDate, res.result.data || [])
    }).catch(err => {
      if (!current()) return
      this._dailyReviewRequestDate = ''
      console.error(err)
    })
  },

  showDailyReview(date, records) {
    const review = feedingAudit.buildDailyReview(records)
    const previous = this.data.dailyReview
    const draft = previous.date === date && !previous.saved ? previous : {}
    this.setData({ dailyReview: {
      visible: true, date, feedingCount: review.feedingCount,
      totalMilk: review.totalMilk, closePairCount: review.closePairs.length,
      rating: draft.rating || '', note: draft.note || '', saved: false
    } })
    return this.loadReviewSleep()
  },

  reviewGuard() {
    const { familyCode, todayDate, dailyReview } = this.data
    const generation = this._homeGeneration
    return () => this._homeActive !== false && this._homeGeneration === generation &&
      this.data.familyCode === familyCode && this.data.todayDate === todayDate &&
      this.data.dailyReview.visible && this.data.dailyReview.date === dailyReview.date
  },

  async loadReviewSleep() {
    const { familyCode, todayDate, dailyReview: review } = this.data
    if (!review.visible || review.loading || review.saving) return
    const current = this.reviewGuard()
    this.setData({ dailyReview: { ...review, loading: true, loadFailed: false } })
    try {
      const night = await readReviewNight(familyCode, todayDate)
      if (!current()) return
      const latest = this.data.dailyReview
      this.setData({ dailyReview: {
        ...latest, loading: false, loadFailed: false, saved: !!night,
        rating: night ? night.rating : latest.rating,
        note: night ? night.note || '' : latest.note
      } })
    } catch (err) {
      if (current()) this.setData({ dailyReview: { ...this.data.dailyReview, loading: false, loadFailed: true } })
    }
  },

  selectReviewRating(e) {
    const { rating } = e.currentTarget.dataset
    const review = this.data.dailyReview
    if (review.saved || review.loading || review.saving || !sleepLog.getNightRatingMeta(rating)) return
    this.setData({ dailyReview: { ...review, rating } })
  },

  bindReviewNote(e) {
    const review = this.data.dailyReview
    if (!review.saved && !review.loading && !review.saving) this.setData({ dailyReview: { ...review, note: e.detail.value } })
  },

  confirmDailyReview() {
    const { todayDate, dailyReview: review } = this.data
    if (!review.visible || review.loading || review.saving) return
    if (todayDate !== todayStr()) return this.onShow()
    if (!review.rating || review.loadFailed) {
      return this.promptReviewSkip(review.loadFailed ? '未能读取昨晚睡眠' : '还没记录昨晚睡眠')
    }
    return this.saveDailyReview(false)
  },

  promptReviewSkip(title) {
    const current = this.reviewGuard()
    wx.showModal({
      title,
      content: '可以返回填写，或仅核对奶量，稍后在「睡眠小睡」里补记。',
      cancelText: '返回',
      confirmText: '仅核对',
      success: res => {
        if (res.confirm && current()) this.saveDailyReview(true)
      }
    })
  },

  async saveDailyReview(skipSleep) {
    const { familyCode, todayDate, dailyReview: review } = this.data
    if (!review.visible || review.saving || review.loading || todayDate !== todayStr()) return
    const current = this.reviewGuard()
    let savingSleep = !skipSleep && !review.saved
    this.setData({ dailyReview: { ...review, saving: true } })
    try {
      if (savingSleep) {
        const note = review.note.trim()
        const { result } = await wx.cloud.callFunction({
          name: 'sleepRecord',
          data: { action: 'createNightRating', familyCode, data: { date: todayDate, rating: review.rating, note } }
        })
        const existing = result && result.existing
        if (!result || (!result.success && !existing)) throw new Error('保存睡眠评级失败')
        pageSnapshot.invalidate('sleep')
        if (!current()) return
        if (existing) {
          this.setData({ dailyReview: { ...review, saving: false, saved: true, rating: existing.rating, note: existing.note || '' } })
          wx.showToast({ title: '已有评级，请核对', icon: 'none' })
          return
        }
        this.setData({ dailyReview: { ...review, saving: true, saved: true, note } })
        savingSleep = false
      }
      const res = await wx.cloud.callFunction({
        name: 'dailyReview',
        data: { action: 'confirm', familyCode, date: review.date }
      })
      if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'confirm failed')
      if (current()) this.setData({ dailyReview: emptyDailyReview() })
    } catch (err) {
      if (!current()) return
      this.setData({ dailyReview: { ...this.data.dailyReview, saving: false } })
      if (savingSleep) return this.promptReviewSkip('睡眠未保存，可返回重试')
      wx.showToast({ title: dailyReviewError.formatDailyReviewError(err), icon: 'none' })
    }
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

  goDailyCare() {
    wx.navigateTo({ url: '/pages/dailyCare/dailyCare' })
  },

  markCareUnavailable() {
    this._dailyCareState = null
    this.setData({ dailyCareCard: { visible: false, items: [], unavailable: true } })
  },

  retryDailyCare() {
    this._homeSummaryUnavailable = false
    const today = todayStr()
    if (this.data.todayDate && this.data.todayDate !== today) return this.onShow()
    this.loadHomeSummary(this.data.currentDate || today, today)
  },

  quickLogDailyCare(e) {
    if (this._dailyCareSavingOp) return
    const { name, dosage } = (e && e.currentTarget && e.currentTarget.dataset) || {}
    const item = this.data.dailyCareCard.items.find(entry => entry.name === name)
    if (!item || !this.data.dailyCareCard.visible) return
    const familyCode = this.data.familyCode
    const saveDate = todayStr()
    if (saveDate !== this.data.todayDate) return this.onShow()
    const cleanDosage = dosage ? String(dosage).trim() : ''
    const retries = this._careRetries || (this._careRetries = new Map())
    const key = JSON.stringify([name, cleanDosage, item.takenCount])
    const op = retries.get(key) || { requestId: createRequestId(), time: nowTimeStr() }
    retries.set(key, op)
    this._dailyCareSavingOp = op
    this.setData({ dailyCareSaving: true })
    return wx.cloud.callFunction({
      name: 'dailyCare',
      data: {
        action: 'add',
        familyCode,
        first: !item.taken,
        requestId: op.requestId,
        data: {
          date: saveDate,
          time: op.time,
          itemName: name,
          dosage: cleanDosage,
          note: ''
        }
      }
    }).then(res => {
      if (this._dailyCareSavingOp === op) this._dailyCareSavingOp = null
      if (!res.result || !res.result.success) {
        throw new Error((res.result && res.result.error) || '打卡失败')
      }
      retries.delete(key)
      pageSnapshot.invalidate('dailyCare')
      pageSnapshot.invalidate('home')
      if (this.data.familyCode !== familyCode) return
      const added = res.result.existing || {
        _id: res.result._id || `local_${Date.now()}`,
        date: saveDate,
        time: op.time,
        itemName: name,
        dosage: cleanDosage
      }
      const rev = this._dailyCareMutationRev = (this._dailyCareMutationRev || 0) + 1
      this._dailyCareLocalAdds = (this._dailyCareLocalAdds || []).concat([{ rev, record: added }])
      if (this._homeActive === false) return
      this.setData({ dailyCareSaving: false })
      if (saveDate !== this.data.todayDate) return this.onShow()
      const toastTitle = `已登记 ${name}${cleanDosage ? ' ' + cleanDosage : ''}`
      wx.showToast(res.result.existing
        ? { title: '已登记，未重复添加', icon: 'none' }
        : { title: toastTitle, icon: toastTitle.length > 7 ? 'none' : 'success' })
      if (this._dailyCareState) {
        if (!this._dailyCareState.todayRecords.some(r => r._id === added._id)) {
          this._dailyCareState.todayRecords.push(added)
        }
        if (!this._dailyCareState.recentRecords.some(r => r._id === added._id)) {
          this._dailyCareState.recentRecords.push(added)
        }
        this.setData({
          dailyCareCard: dailyCare.buildHomeDailyCareCard({
            plan: this._dailyCareState.plan,
            todayRecords: this._dailyCareState.todayRecords,
            recentRecords: this._dailyCareState.recentRecords,
            today: saveDate
          })
        })
      }
    }).catch(err => {
      if (this._dailyCareSavingOp === op) this._dailyCareSavingOp = null
      console.error(err)
      if (this._homeActive === false || this.data.familyCode !== familyCode) return
      const card = this.data.dailyCareCard
      const items = card.items.map(row => row.name === name ? { ...row, statusText: '结果待确认', actionText: '重试' } : row)
      this.setData({ dailyCareSaving: false, dailyCareCard: { ...card, items } })
      wx.showToast({ title: '登记结果待确认，请重试', icon: 'none' })
    })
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
  },

  goToday() {
    this.switchToDate(this.data.todayDate)
  },

  onQuickWaterInput(e) {
    if (e.detail.value === this.data.quickWaterMl) return
    this._quickRequest = null
    this.setData({ quickWaterMl: e.detail.value, quickRetryAt: '' })
  },

  onQuickFormula(e) {
    if (e.detail.value === this.data.quickFormula) return
    this._quickRequest = null
    this.setData({ quickFormula: e.detail.value, quickRetryAt: '' })
  },

  quickSave() {
    if (this.data.quickSaving) return
    const formula = Number(this.data.quickFormula)
    const waterMl = feedingAudit.parseWaterMl(this.data.quickWaterMl)
    if (!Number.isFinite(formula) || formula < 0) {
      wx.showToast({ title: '请检查奶粉量', icon: 'none' })
      return
    }
    if (waterMl === null) {
      wx.showToast({ title: '饮水量请填非负整数', icon: 'none' })
      return
    }
    if (formula === 0 && waterMl === 0) {
      wx.showToast({ title: '请填写奶粉或饮水量', icon: 'none' })
      return
    }

    const familyCode = this.data.familyCode
    if (!familyCode) {
      wx.showToast({ title: '缺少家庭码', icon: 'none' })
      return
    }

    this.setData({ quickSaving: true })
    this._quickLoading = true
    wx.showLoading({ title: '保存中...', mask: true })
    const hideQuickLoading = () => {
      if (!this._quickLoading) return
      this._quickLoading = false
      wx.hideLoading()
    }
    // 回包丢失时继续提交原时间和编号，成功后相同用量也可以另记一次。
    const key = JSON.stringify([familyCode, formula, waterMl])
    if (!this._quickRequest || this._quickRequest.key !== key) {
      this._quickRequest = { key, requestId: createRequestId(), date: todayStr(), time: nowTimeStr() }
    }
    const { requestId, date: saveDate, time } = this._quickRequest
    const failed = () => {
      if (this.data.familyCode !== familyCode) return
      this.setData({ quickSaving: false, quickRetryAt: saveDate + ' ' + time })
      if (this._homeActive !== false) wx.showToast({ title: '未确认保存结果，请重试', icon: 'none' })
    }
    wx.cloud.callFunction({
      name: 'addRecord',
      data: {
        familyCode,
        date: saveDate,
        time,
        requestId,
        breastMilk: 0,
        formula,
        total: formula,
        waterMl,
        stool: false,
        stoolDesc: ''
      }
    }).then(res => {
      hideQuickLoading()
      if (this.data.familyCode !== familyCode) return
      if (res.result && res.result.success) {
        this._quickRequest = null
        const nowToday = todayStr()
        feedingReminderCache.clearForToday(familyCode, nowToday)
        if (saveDate !== nowToday) feedingReminderCache.clearForToday(familyCode, saveDate)
        this.setData({ quickFormula: '', quickWaterMl: '', quickRetryAt: '', quickSaving: false })
        if (this._homeActive === false) return
        wx.showToast({ title: '已保存', icon: 'success' })
        if (saveDate !== this.data.todayDate || nowToday !== this.data.todayDate) {
          this.onShow()
        } else if (this.data.currentDate === this.data.todayDate) {
          this.fetchRecords(this.data.todayDate)
        }
      } else {
        failed()
      }
    }).catch(() => {
      hideQuickLoading()
      failed()
    })
  }
})

// 首页「快捷记奶/喝水 + 喂养间隔提醒与推荐」子模块

const RECOMMENDATION_WINDOW_DAYS = 10
const RECOMMENDATION_READY_TEXT = `根据过去 ${RECOMMENDATION_WINDOW_DAYS} 个完整日记录，白天与夜间分别计算`

function formatIntervalText(minutes) {
  if (minutes < 0) return ''
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (m === 0) return h + ' 小时'
  return h + ' 小时 ' + m + ' 分钟'
}

function createQuickFeedMethods({ dateUtil, feedingAudit, feedingReminderCache, pageSnapshot, createRequestId }) {
  return {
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
        this._quickRequest = { key, requestId: createRequestId(), date: dateUtil.todayStr(), time: dateUtil.nowTimeStr() }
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
          const nowToday = dateUtil.todayStr()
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
  }
}

module.exports = {
  RECOMMENDATION_WINDOW_DAYS,
  RECOMMENDATION_READY_TEXT,
  formatIntervalText,
  createQuickFeedMethods
}

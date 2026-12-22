// 首页「昨日记录审查 + 昨晚睡眠评级」子模块（无模块级可变状态，由 index.js 注入依赖）

function emptyDailyReview() {
  return { visible: false, date: '', feedingCount: 0, totalMilk: 0, closePairCount: 0 }
}

function createReviewMethods({ dateUtil, feedingAudit, pageSnapshot, dailyReviewError, sleepLog }) {
  // 昨晚的评级按醒来当天保存，与当前正在查看的喂养日期无关。
  async function readReviewNight(familyCode, today) {
    const { result } = await wx.cloud.callFunction({
      name: 'sleepRecord',
      data: { action: 'list', familyCode, startDate: today, endDateExclusive: dateUtil.addDays(today, 1) }
    })
    if (!result || !result.success || !Array.isArray(result.data)) throw new Error('读取睡眠评级失败')
    return sleepLog.getNightRatingForDate(result.data, today)
  }

  return {
    viewReviewDay() {
      const reviewDate = this.data.dailyReview && this.data.dailyReview.date
      if (!reviewDate) return
      this.switchToDate(reviewDate)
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
      this.setData({
        dailyReview: {
          visible: true,
          date,
          feedingCount: review.feedingCount,
          totalMilk: review.totalMilk,
          closePairCount: review.closePairs.length,
          rating: draft.rating || '',
          note: draft.note || '',
          saved: false
        }
      })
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
        this.setData({
          dailyReview: {
            ...latest,
            loading: false,
            loadFailed: false,
            saved: !!night,
            rating: night ? night.rating : latest.rating,
            note: night ? night.note || '' : latest.note
          }
        })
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
      if (todayDate !== dateUtil.todayStr()) return this.onShow()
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
      if (!review.visible || review.saving || review.loading || todayDate !== dateUtil.todayStr()) return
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
    }
  }
}

module.exports = {
  emptyDailyReview,
  createReviewMethods
}

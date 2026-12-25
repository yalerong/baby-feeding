// 首页「昨日记录审查 + 昨晚睡眠评级」子模块（无模块级可变状态，由 index.js 注入依赖）

function emptyDailyReview() {
  return { visible: false, date: '', feedingCount: 0, totalMilk: 0, closePairCount: 0, wakeCount: null, rating: '', ratingLabel: '', ratingManual: false }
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
      const draftWake = sleepLog.normalizeWakeCount(draft.wakeCount)
      const draftAuto = draftWake !== null ? sleepLog.ratingFromWakeCount(draftWake) : ''
      const draftManual = Boolean(draft.ratingManual && draftAuto && draft.rating && draft.rating !== draftAuto)
      const draftRating = draftManual ? draft.rating : (draftAuto || draft.rating || '')
      const draftMeta = sleepLog.getNightRatingMeta(draftRating)
      this.setData({
        dailyReview: {
          visible: true,
          date,
          feedingCount: review.feedingCount,
          totalMilk: review.totalMilk,
          closePairCount: review.closePairs.length,
          wakeCount: draftWake,
          rating: draftRating,
          ratingLabel: draftMeta ? draftMeta.label : '',
          ratingManual: draftManual,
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
            wakeCount: night ? night.wakeCount : latest.wakeCount,
            rating: night ? night.rating : latest.rating,
            ratingLabel: night ? night.ratingLabel : (latest.ratingLabel || ''),
            ratingManual: night ? Boolean(night.ratingManual) : Boolean(latest.ratingManual),
            note: night ? night.note || '' : latest.note
          }
        })
      } catch (err) {
        if (current()) this.setData({ dailyReview: { ...this.data.dailyReview, loading: false, loadFailed: true } })
      }
    },

    selectReviewWakeCount(e) {
      const wakeCount = sleepLog.normalizeWakeCount(e.currentTarget.dataset.count)
      const review = this.data.dailyReview
      if (review.saved || review.loading || review.saving || wakeCount === null) return
      const rating = sleepLog.ratingFromWakeCount(wakeCount)
      const meta = sleepLog.getNightRatingMeta(rating)
      this.setData({
        dailyReview: {
          ...review,
          wakeCount,
          rating,
          ratingLabel: meta ? meta.label : '',
          ratingManual: false
        }
      })
    },

    stepReviewWakeCount(e) {
      const review = this.data.dailyReview
      if (review.saved || review.loading || review.saving) return
      const delta = Number(e.currentTarget.dataset.delta) || 0
      if (!delta) return
      const base = sleepLog.normalizeWakeCount(review.wakeCount)
      const next = Math.max(0, Math.min(sleepLog.MAX_NIGHT_WAKE_COUNT, (base !== null ? base : 5) + delta))
      const rating = sleepLog.ratingFromWakeCount(next)
      const meta = sleepLog.getNightRatingMeta(rating)
      this.setData({
        dailyReview: {
          ...review,
          wakeCount: next,
          rating,
          ratingLabel: meta ? meta.label : '',
          ratingManual: false
        }
      })
    },

    cycleReviewRating() {
      const review = this.data.dailyReview
      if (review.saved || review.loading || review.saving || !review.rating) return
      const nextRating = sleepLog.nextNightRating(review.rating)
      const meta = sleepLog.getNightRatingMeta(nextRating)
      const autoRating = review.wakeCount !== null && review.wakeCount !== undefined
        ? sleepLog.ratingFromWakeCount(review.wakeCount)
        : ''
      this.setData({
        dailyReview: {
          ...review,
          rating: nextRating,
          ratingLabel: meta ? meta.label : '',
          ratingManual: Boolean(autoRating && nextRating !== autoRating)
        }
      })
    },

    toggleReviewNoteTag(e) {
      const review = this.data.dailyReview
      const tag = e.currentTarget.dataset.tag
      if (review.saved || review.loading || review.saving || !tag) return
      this.setData({
        dailyReview: {
          ...review,
          note: sleepLog.toggleNoteTag(review.note, tag)
        }
      })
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
          const wakeCount = sleepLog.normalizeWakeCount(review.wakeCount)
          const autoRating = wakeCount !== null ? sleepLog.ratingFromWakeCount(wakeCount) : ''
          const ratingManual = Boolean(review.ratingManual && autoRating && review.rating && review.rating !== autoRating)
          const payload = {
            date: todayDate,
            rating: ratingManual ? review.rating : (autoRating || review.rating),
            ...(wakeCount !== null ? { wakeCount } : {}),
            ...(ratingManual ? { ratingManual: true } : {}),
            note
          }
          const { result } = await wx.cloud.callFunction({
            name: 'sleepRecord',
            data: { action: 'createNightRating', familyCode, data: payload }
          })
          const existing = result && result.existing
          if (!result || (!result.success && !existing)) throw new Error('保存睡眠评级失败')
          pageSnapshot.invalidate('sleep')
          if (!current()) return
          if (existing) {
            const existingRating = sleepLog.getEffectiveNightRating(existing) || existing.rating || ''
            const existingMeta = sleepLog.getNightRatingMeta(existingRating)
            const existingWake = sleepLog.normalizeWakeCount(existing.wakeCount)
            const existingAuto = existingWake !== null ? sleepLog.ratingFromWakeCount(existingWake) : ''
            this.setData({
              dailyReview: {
                ...review,
                saving: false,
                saved: true,
                wakeCount: existingWake,
                rating: existingRating,
                ratingLabel: existingMeta ? existingMeta.label : '',
                ratingManual: Boolean(existing.ratingManual && existingAuto && existingRating !== existingAuto),
                note: existing.note || ''
              }
            })
            wx.showToast({ title: '已有夜间记录，请核对', icon: 'none' })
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

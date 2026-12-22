// 首页「日常调理打卡卡片」子模块

function createDailyCareMethods({ dateUtil, dailyCare, pageSnapshot, createRequestId }) {
  return {
    goDailyCare() {
      wx.navigateTo({ url: '/pages/dailyCare/dailyCare' })
    },

    applyHomeDailyCare(dailyCarePayload, today, dailyCareRev) {
      if (dailyCarePayload && Array.isArray(dailyCarePayload.todayRecords)) {
        const todayRecords = dailyCarePayload.todayRecords.slice()
        const recentRecords = Array.isArray(dailyCarePayload.recentRecords) ? dailyCarePayload.recentRecords.slice() : []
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
          plan: dailyCarePayload.plan,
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
      } else {
        this.markCareUnavailable()
      }
    },

    markCareUnavailable() {
      this._dailyCareState = null
      this.setData({ dailyCareCard: { visible: false, items: [], unavailable: true } })
    },

    retryDailyCare() {
      this._homeSummaryUnavailable = false
      const today = dateUtil.todayStr()
      if (this.data.todayDate && this.data.todayDate !== today) return this.onShow()
      this.loadHomeSummary(this.data.currentDate || today, today)
    },

    quickLogDailyCare(e) {
      if (this._dailyCareSavingOp) return
      const { name, dosage } = (e && e.currentTarget && e.currentTarget.dataset) || {}
      const item = this.data.dailyCareCard.items.find(entry => entry.name === name)
      if (!item || !this.data.dailyCareCard.visible) return
      const familyCode = this.data.familyCode
      const saveDate = dateUtil.todayStr()
      if (saveDate !== this.data.todayDate) return this.onShow()
      const cleanDosage = dosage ? String(dosage).trim() : ''
      const retries = this._careRetries || (this._careRetries = new Map())
      const key = JSON.stringify([name, cleanDosage, item.takenCount])
      const op = retries.get(key) || { requestId: createRequestId(), time: dateUtil.nowTimeStr() }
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
    }
  }
}

module.exports = {
  createDailyCareMethods
}

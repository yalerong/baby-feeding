// 首页「VD / VAD 每日补剂提醒与实时同步」子模块

function createSupplementMethods({ dateUtil, supplementSync, pageSnapshot }) {
  return {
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
      const requestDate = dateUtil.todayStr()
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
    }
  }
}

module.exports = {
  createSupplementMethods
}

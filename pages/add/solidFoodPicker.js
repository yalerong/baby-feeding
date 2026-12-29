// 录入页「辅食候选加载、当日菜单联动与快捷点选」子模块（无模块级可变状态，由 add.js 注入依赖）

function createSolidFoodPickerMethods({ dateUtil, menuData, solidFood, foodUnlock, pageSnapshot, menuStorage }) {
  return {
    loadSolidFoodOptions(refreshTrials = false) {
      this.setData({
        solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(this.data.date),
        solidFoodFrequentDishes: this.getFrequentSolidFoodDishes(this.data.date),
        solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, this.data.solidFoodFoods)
      })
      const familyCode = wx.getStorageSync('familyCode') || ''
      return Promise.all([
        this.loadFrequentSolidFoods(),
        refreshTrials || this._solidFoodTrialsFamily !== familyCode ? this.loadSolidFoodQuickTags() : Promise.resolve()
      ])
    },

    getPlannedSolidFoodDishes(date) {
      if (!date) return []
      const weekStart = menuData.weekStartFor(date)
      const byWeek = this._plannedMenuByWeek && Object.prototype.hasOwnProperty.call(this._plannedMenuByWeek, weekStart)
        ? this._plannedMenuByWeek[weekStart] : undefined
      const loaded = byWeek && Array.isArray(byWeek.days) && byWeek.days.some(day => day && day.date === date)
        ? byWeek
        : (this._plannedMenuPlan && Array.isArray(this._plannedMenuPlan.days) &&
          this._plannedMenuPlan.days.some(day => day && day.date === date)
          ? this._plannedMenuPlan : null)
      const plan = loaded || this.getLocalDraftMenuPlan(date) || this.getGeneratedMenuPlan(date)
      return solidFood.plannedDishesForDate(plan, date, menuData.MEAL_LABELS)
    },

    getGeneratedMenuPlan(date) {
      const birthDate = wx.getStorageSync('babyBirthDate') || ''
      if (!birthDate || !date) return null
      const weekStart = menuData.weekStartFor(date)
      const familyCode = wx.getStorageSync('familyCode') || ''
      const hasTrials = familyCode && this._solidFoodTrialsFamily === familyCode && Array.isArray(this._foodTrials)
      return menuData.generateWeeklyMenu({
        birthDate,
        weekStart,
        excludedIngredients: hasTrials ? foodUnlock.getExcludedIngredients(this._foodTrials) : [],
        unlockedFoods: hasTrials ? foodUnlock.getUnlockedFoodNames(this._foodTrials) : null
      })
    },

    getLocalDraftMenuPlan(date) {
      const familyCode = wx.getStorageSync('familyCode') || ''
      const birthDate = wx.getStorageSync('babyBirthDate') || ''
      if (!familyCode || !birthDate) return null
      const weekStart = date ? menuData.weekStartFor(date) : menuData.getDefaultPlanningWeekStart({ birthDate, today: dateUtil.todayStr() })
      return wx.getStorageSync(menuStorage.draftKey(familyCode, weekStart)) ||
        wx.getStorageSync(menuStorage.planKey(familyCode, weekStart)) || null
    },

    loadPlannedMenuForDate(date) {
      const context = this.addReadContext()
      const familyCode = context.familyCode
      const birthDate = wx.getStorageSync('babyBirthDate') || ''
      if (!familyCode || !birthDate || !date) return Promise.resolve()
      const weekStart = menuData.weekStartFor(date)
      this._plannedMenuByWeek = this._plannedMenuByWeek || {}
      if (Object.prototype.hasOwnProperty.call(this._plannedMenuByWeek, weekStart)) return Promise.resolve()
      const draft = wx.getStorageSync(menuStorage.draftKey(familyCode, weekStart))
      const key = pageSnapshot.key({ operation: 'weeklyMenu', familyCode, weekStart })
      return pageSnapshot.fetch('add', key, () => wx.cloud.callFunction({
        name: 'weeklyMenu',
        data: { action: 'get', familyCode, weekStart }
      }).then(res => {
        if (!res.result || !res.result.success) throw new Error('weekly menu read failed')
        return res.result.data || null
      })).then(savedPlan => {
        if (!this.isCurrentAddRead(context)) return
        this._plannedMenuByWeek[weekStart] = draft || savedPlan || null
        if (this.data.solidFood && this.data.date && menuData.weekStartFor(this.data.date) === weekStart) {
          this.setData({ solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(this.data.date) })
        }
      }).catch(err => {
        if (this.isCurrentAddRead(context)) console.error(err)
      })
    },

    getFrequentSolidFoodDishes(date) {
      const birthDate = wx.getStorageSync('babyBirthDate') || ''
      const ageMonth = Math.max(6, dateUtil.monthsBetween(birthDate, date || dateUtil.todayStr()))
      return solidFood.rankFrequentDishes({
        records: this._recentSolidFoodRecords || [],
        ageMonth,
        customDishes: this._customDishes || [],
        libraryDishes: this._libraryDishes || []
      })
    },

    getSolidFoodQuickTags(date, selectedFoods) {
      const birthDate = wx.getStorageSync('babyBirthDate') || ''
      const ageMonth = Math.max(6, dateUtil.monthsBetween(birthDate, date || dateUtil.todayStr()))
      const selected = solidFood.normalizeFoods(selectedFoods)
      return solidFood.getQuickFoodNames({ ageMonth, trials: this._foodTrials || [] }).map(name => ({
        name,
        selected: selected.includes(name)
      }))
    },

    loadSolidFoodQuickTags() {
      const context = this.addReadContext()
      const familyCode = context.familyCode
      if (!familyCode) {
        this._foodTrials = []
        this.setData({ solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, this.data.solidFoodFoods) })
        return Promise.resolve()
      }
      const key = pageSnapshot.key({ operation: 'foodTrials', familyCode })
      return pageSnapshot.fetch('add', key, () => wx.cloud.callFunction({ name: 'foodTrial', data: { action: 'list', familyCode } }))
        .then(res => {
          if (!this.isCurrentAddRead(context)) return
          if (!res.result || !res.result.success) throw new Error((res.result && res.result.error) || 'foodTrial list failed')
          this._foodTrials = res.result.data || []
          this._solidFoodTrialsFamily = familyCode
          this.setData({
            solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, this.data.solidFoodFoods),
            solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(this.data.date)
          })
        })
        .catch(err => {
          if (!this.isCurrentAddRead(context)) return
          console.error(err)
          this._foodTrials = []
          this._solidFoodTrialsFamily = ''
          this.setData({ solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, this.data.solidFoodFoods) })
        })
    },

    // 常吃列表 = 最近 30 天辅食记录 + 本周菜单里家长自己写的菜（含未保存草稿）+ 家庭菜谱库
    loadFrequentSolidFoods() {
      const context = this.addReadContext()
      const familyCode = context.familyCode
      if (!familyCode) return Promise.resolve()
      const today = dateUtil.todayStr()
      const birthDate = wx.getStorageSync('babyBirthDate') || ''
      const key = pageSnapshot.key({ operation: 'solidFoodCandidates', familyCode, birthDate, today })
      if (this._solidFoodCandidatesKey === key) return Promise.resolve()
      return pageSnapshot.fetch('add', key, () => {
        let complete = true
        const failed = () => { complete = false; return [] }
        const recordsReq = wx.cloud.callFunction({
          name: 'getRecords',
          data: { familyCode, startDate: dateUtil.addDays(today, -30), endDateExclusive: dateUtil.addDays(today, 1) }
        }).then(res => {
          if (!res.result || !res.result.success) throw new Error('recent records read failed')
          return res.result.data || []
        }).catch(failed)
        let defaultWeekStart = ''
        let menuReq = Promise.resolve({ customDishes: [], plan: null })
        if (birthDate) {
          defaultWeekStart = menuData.getDefaultPlanningWeekStart({ birthDate, today })
          const draft = wx.getStorageSync(menuStorage.draftKey(familyCode, defaultWeekStart))
          menuReq = wx.cloud.callFunction({ name: 'weeklyMenu', data: { action: 'get', familyCode, weekStart: defaultWeekStart } })
            .then(res => {
              if (!res.result || !res.result.success) throw new Error('weekly menu read failed')
              return res.result.data || null
            }).catch(() => { complete = false; return null })
            .then(savedPlan => {
              const merged = solidFood.customDishesFromPlan(draft)
              solidFood.customDishesFromPlan(savedPlan).forEach(dish => {
                if (!merged.some(item => item.name === dish.name)) merged.push(dish)
              })
              return { customDishes: merged, plan: draft || savedPlan || null }
            })
        }
        const libraryReq = wx.cloud.callFunction({ name: 'customDish', data: { action: 'list', familyCode } })
          .then(res => {
            if (!res.result || !res.result.success) throw new Error('dish library read failed')
            return solidFood.libraryDishesFromDocs(res.result.data)
          }).catch(failed)
        return Promise.all([recordsReq, menuReq, libraryReq])
          .then(([records, menuResult, libraryDishes]) => ({
            records,
            customDishes: menuResult.customDishes,
            plannedMenuPlan: menuResult.plan,
            defaultWeekStart,
            libraryDishes,
            complete
          }))
      }).then(({ records, customDishes, plannedMenuPlan, defaultWeekStart, libraryDishes, complete }) => {
        if (!this.isCurrentAddRead(context)) return
        this._recentSolidFoodRecords = records
        this._customDishes = customDishes
        this._plannedMenuPlan = plannedMenuPlan
        this._plannedMenuByWeek = this._plannedMenuByWeek || {}
        if (defaultWeekStart) this._plannedMenuByWeek[defaultWeekStart] = plannedMenuPlan
        this._libraryDishes = libraryDishes
        this._solidFoodCandidatesKey = complete ? key : ''
        this.setData({
          solidFoodPlannedDishes: this.getPlannedSolidFoodDishes(this.data.date),
          solidFoodFrequentDishes: this.getFrequentSolidFoodDishes(this.data.date)
        })
        if (this.data.date && defaultWeekStart && menuData.weekStartFor(this.data.date) !== defaultWeekStart) {
          this.loadPlannedMenuForDate(this.data.date)
        }
      })
    },

    bindSolidFoodChange(e) {
      const enabled = e.detail.value
      if (!enabled) {
        this.setData({
          solidFood: false,
          solidFoodDishId: '',
          solidFoodName: '',
          solidFoodCustomName: '',
          solidFoodGrams: '',
          solidFoodFoods: [],
          solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, []),
          solidFoodReused: false
        })
        return
      }

      const lastSelection = solidFood.restoreLastSelection(wx.getStorageSync('lastSolidFoodSelection'))
      if (lastSelection) {
        this.setData({
          solidFood: true,
          solidFoodDishId: lastSelection.solidFoodDishId,
          solidFoodName: lastSelection.solidFoodDishName,
          solidFoodCustomName: lastSelection.solidFoodDishId ? '' : lastSelection.solidFoodDishName,
          solidFoodGrams: String(lastSelection.solidFoodGrams),
          solidFoodFoods: lastSelection.solidFoodFoods || [],
          solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, lastSelection.solidFoodFoods),
          solidFoodReused: true
        })
        return this.loadSolidFoodOptions()
      }
      this.setData({ solidFood: true, solidFoodReused: false })
      return this.loadSolidFoodOptions()
    },

    selectFrequentSolidFood(e) {
      const { dishId, name, foods } = e.currentTarget.dataset
      const dish = menuData.getDishById(dishId)
      if (dish) {
        this.setData({
          solidFoodDishId: dish.id,
          solidFoodName: dish.name,
          solidFoodCustomName: '',
          solidFoodFoods: [],
          solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, []),
          solidFoodReused: false
        })
        return
      }
      if (!name) return
      this.setData({
        solidFoodDishId: '',
        solidFoodName: name,
        solidFoodCustomName: name,
        solidFoodFoods: Array.isArray(foods) ? foods : [],
        solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, foods),
        solidFoodReused: false
      })
    },

    selectSolidFoodQuickTag(e) {
      const foodName = e.currentTarget.dataset.name
      if (!foodName) return
      const selected = this.data.solidFoodQuickTags.filter(item => item.selected).map(item => item.name)
      const index = selected.indexOf(foodName)
      if (index >= 0) selected.splice(index, 1)
      else selected.push(foodName)
      const name = solidFood.buildQuickFoodName(selected)
      this.setData({
        solidFoodDishId: '',
        solidFoodName: name,
        solidFoodCustomName: name,
        solidFoodFoods: selected,
        solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, selected),
        solidFoodReused: false
      })
    },

    bindSolidFoodCustomNameInput(e) {
      const name = e.detail.value
      this.setData({
        solidFoodDishId: '',
        solidFoodName: name,
        solidFoodCustomName: name,
        solidFoodFoods: [],
        solidFoodQuickTags: this.getSolidFoodQuickTags(this.data.date, []),
        solidFoodReused: false
      })
    },

    bindSolidFoodGramsInput(e) {
      this.setData({ solidFoodGrams: e.detail.value, solidFoodReused: false })
    },

    useSolidFoodGramPreset(e) {
      this.setData({ solidFoodGrams: String(e.currentTarget.dataset.grams), solidFoodReused: false })
    }
  }
}

module.exports = { createSolidFoodPickerMethods }

// 统计页「喂养柱状图 Canvas 绘制与点击/滑动交互」子模块（无模块级可变状态，由 stats.js 注入依赖）

function createFeedingChartMethods({ withChartCanvas }) {
  return {
    drawChart(dailyStats) {
      if (this._statsActive === false) return
      const drawSeq = this._chartDrawSeq = (this._chartDrawSeq || 0) + 1
      if (!dailyStats || dailyStats.length === 0) {
        this.setData({ chartHitAreas: [], selectedChartItem: null })
        withChartCanvas('#chartCanvas', this.data.pixelRatio, () => {})
        return
      }
      const data = [...dailyStats].sort((a, b) => a.date.localeCompare(b.date))
      const seq = this._statsSeq
      const viewMode = this.data.viewMode
      const selectedMonth = this.data.selectedMonth
      const chartMetric = this.data.chartMetric || 'all'
      const waterOnlyChart = chartMetric === 'water'

      withChartCanvas('#chartCanvas', this.data.pixelRatio, (ctx, width, height) => {
        if (this._statsActive === false || this._statsSeq !== seq || this._chartDrawSeq !== drawSeq ||
            this.data.viewMode !== viewMode || this.data.selectedMonth !== selectedMonth ||
            (this.data.chartMetric || 'all') !== chartMetric) return
        const padding = { top: 60, right: 15, bottom: 50, left: 45 }
        const chartW = width - padding.left - padding.right
        const chartH = height - padding.top - padding.bottom

        const maxVal = Math.max(...data.map(d => {
          const water = Number(d.waterMl) || 0
          if (waterOnlyChart) return water
          const milk = (Number(d.breast) || 0) + (Number(d.formula) || 0)
          return milk + water
        }), 1)
        const yStep = waterOnlyChart && maxVal <= 100 ? 20 : 50
        const yMax = Math.ceil(maxVal * 1.1 / yStep) * yStep

        const ySteps = 5
        ctx.textAlign = 'right'
        ctx.textBaseline = 'middle'
        ctx.font = '10px sans-serif'
        ctx.fillStyle = '#999'
        ctx.strokeStyle = '#eee'
        ctx.lineWidth = 1

        for (let i = 0; i <= ySteps; i++) {
          const yVal = (yMax / ySteps) * i
          const y = padding.top + chartH - (yVal / yMax) * chartH
          ctx.fillText(String(Math.round(yVal)), padding.left - 6, y)
          if (i > 0) {
            ctx.beginPath()
            ctx.moveTo(padding.left, y)
            ctx.lineTo(padding.left + chartW, y)
            ctx.stroke()
          }
        }

        const barCount = data.length
        const slotWidth = chartW / barCount
        const barWidth = Math.min(slotWidth * 0.65, 28)
        const barOffset = (slotWidth - barWidth) / 2
        const hitAreas = []
        let tooltipInfo = null
        const flatTop = { tl: 0, tr: 0, bl: 0, br: 0 }
        const roundTop = { tl: 3, tr: 3, bl: 0, br: 0 }

        data.forEach((d, i) => {
          const x = padding.left + i * slotWidth + barOffset
          const slotX = padding.left + i * slotWidth
          const breast = waterOnlyChart ? 0 : (Number(d.breast) || 0)
          const formula = waterOnlyChart ? 0 : (Number(d.formula) || 0)
          const water = Number(d.waterMl) || 0
          const breastH = (breast / yMax) * chartH
          const formulaH = (formula / yMax) * chartH
          const waterH = (water / yMax) * chartH
          const isSelected = this.data.selectedChartItem && this.data.selectedChartItem.date === d.date
          hitAreas.push(this.createHitArea(slotX, padding.top, slotWidth, chartH + padding.bottom, d))

          if (breast > 0) {
            ctx.fillStyle = isSelected ? '#FFC940' : '#96D5B0'
            const y = padding.top + chartH - breastH
            const r = (formula > 0 || water > 0) ? flatTop : roundTop
            this.roundRect(ctx, x, y, barWidth, breastH, r, true)
          }

          if (formula > 0) {
            ctx.fillStyle = isSelected ? '#FFBA33' : '#7DBBE8'
            const y = padding.top + chartH - breastH - formulaH
            const r = water > 0 ? flatTop : roundTop
            this.roundRect(ctx, x, y, barWidth, formulaH, r, true)
          }

          if (water > 0) {
            ctx.fillStyle = isSelected ? '#FF9F1C' : '#26C6DA'
            const y = padding.top + chartH - breastH - formulaH - waterH
            this.roundRect(ctx, x, y, barWidth, waterH, roundTop, true)
          }

          const hasTooltipValue = waterOnlyChart ? water > 0 : (breast + formula + water > 0)
          if (isSelected && hasTooltipValue) {
            const barTopY = padding.top + chartH - breastH - formulaH - waterH
            tooltipInfo = {
              barCenterX: x + barWidth / 2,
              barTopY,
              breast,
              formula,
              total: breast + formula,
              waterMl: water,
              waterOnlyChart
            }
          }

          const dateLabel = this.getXAxisLabel(d, i, barCount)
          if (dateLabel) {
            ctx.fillStyle = '#666'
            ctx.textAlign = 'center'
            ctx.textBaseline = 'top'
            ctx.font = '10px sans-serif'
            ctx.fillText(dateLabel, x + barWidth / 2, padding.top + chartH + 6)
          }
        })

        if (tooltipInfo) {
          this.drawTooltip(ctx, tooltipInfo, width)
        }

        const legendY = 8
        const hasBreast = !waterOnlyChart && data.some(day => (Number(day.breast) || 0) > 0)
        const hasWater = data.some(day => (Number(day.waterMl) || 0) > 0)
        const hasFormula = !waterOnlyChart && (data.some(day => (Number(day.formula) || 0) > 0) || !hasWater)
        const legendItems = []
        if (hasBreast) legendItems.push({ label: '母乳', color: '#96D5B0' })
        if (hasFormula) legendItems.push({ label: '奶粉', color: '#7DBBE8' })
        if (hasWater || waterOnlyChart) legendItems.push({ label: '饮水', color: '#26C6DA' })

        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.font = '11px sans-serif'
        const itemWidth = 56
        legendItems.forEach((item, idx) => {
          const lx = width - (legendItems.length - idx) * itemWidth
          ctx.fillStyle = item.color
          ctx.fillRect(lx, legendY, 12, 12)
          ctx.fillStyle = '#666'
          ctx.fillText(item.label, lx + 16, legendY + 6)
        })
        this.setData({ chartHitAreas: hitAreas })
      })
    },

    createHitArea(x, y, width, height, item) {
      return {
        x,
        y,
        width,
        height,
        data: this.createSelectedChartItem(item)
      }
    },

    createSelectedChartItem(item) {
      const breast = item.breast || 0
      const formula = item.formula || 0
      const waterMl = item.waterMl || 0
      const waterOnly = !breast && !formula && waterMl > 0
      const type = waterOnly ? 'water' : (formula > breast ? 'formula' : 'breast')
      return {
        date: item.date,
        type,
        typeLabel: waterOnly ? '饮水' : (type === 'breast' ? '母乳' : '奶粉'),
        value: waterOnly ? waterMl : Math.max(breast, formula),
        breast,
        formula,
        total: item.total || 0,
        waterMl,
        ratio: item.ratio,
        count: this.getFeedingCount(item),
        feedingCount: this.getFeedingCount(item),
        stool: this.getStoolCount(item),
        stoolCount: this.getStoolCount(item)
      }
    },

    resetChartTouch() {
      this._lastTouchHitDate = undefined
      this._selectedBeforeTouch = undefined
      this._touchMoved = false
    },

    clearChartSelection() {
      this.resetChartTouch()
      if (!this.data.selectedChartItem) return
      const all = this._dailyStats || []
      this.setData({
        selectedChartItem: null,
        stats: this.calculateStatsFromDaily(all),
        avgStats: this.calculateAverageStats(all),
        extraAvgStats: this.calculateExtraAverageStats(all),
        displayDailyStats: all
      }, () => this.drawChart(all))
    },

    findChartHit(point) {
      const x = point.x
      const y = point.y
      if (x === null || y === null) return null
      return this.data.chartHitAreas
        .slice()
        .reverse()
        .find(area => x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height) || null
    },

    // 真机 canvas 上 bindtouchstart 返回画布内坐标，bindtap 的 e.detail 却是视口坐标。
    // 优先采用刚发生的 touchstart 命中结果，避免视口偏移导致点击柱子后被误判为空白而立即取消。
    onChartTap(e) {
      if (this._lastTouchHitDate !== undefined) {
        const hitDate = this._lastTouchHitDate
        const beforeDate = this._selectedBeforeTouch
        const moved = this._touchMoved
        this.resetChartTouch()
        if (moved) return
        if (!hitDate || beforeDate === hitDate) this.clearChartSelection()
        return
      }
      const hit = this.findChartHit(this.getChartTapPoint(e))
      if (!hit) {
        this.clearChartSelection()
        return
      }
      if (this.data.selectedChartItem && this.data.selectedChartItem.date === hit.data.date) {
        this.clearChartSelection()
        return
      }
      this.applyChartSelection(hit)
    },

    onChartTouch(e) {
      const hit = this.findChartHit(this.getChartTapPoint(e))
      if (e && e.type === 'touchstart') {
        this._lastTouchHitDate = hit ? hit.data.date : null
        this._selectedBeforeTouch = this.data.selectedChartItem ? this.data.selectedChartItem.date : ''
        this._touchMoved = false
      } else if (e && e.type === 'touchmove') {
        this._touchMoved = true
      }
      if (hit && (!this.data.selectedChartItem || this.data.selectedChartItem.date !== hit.data.date)) {
        this.applyChartSelection(hit)
      }
    },

    applyChartSelection(hit) {
      const selectedDay = (this._dailyStats || []).find(item => item.date === hit.data.date)
      this.setData({
        selectedChartItem: hit.data,
        stats: this.calculateStatsFromDaily(selectedDay ? [selectedDay] : []),
        avgStats: this.calculateAverageStats(selectedDay ? [selectedDay] : []),
        extraAvgStats: this.calculateExtraAverageStats(selectedDay ? [selectedDay] : []),
        displayDailyStats: selectedDay ? [selectedDay] : []
      }, () => this.drawChart(this._dailyStats))
    },

    selectChartItemByPoint(point) {
      const hit = this.findChartHit(point)
      if (hit) {
        if (this.data.selectedChartItem && this.data.selectedChartItem.date === hit.data.date) return
        this.applyChartSelection(hit)
      }
    },

    getChartTapPoint(e) {
      const detail = e.detail || {}
      const touch = e.touches && e.touches[0] ? e.touches[0] : (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0] : null)
      return {
        x: touch && typeof touch.x === 'number' ? touch.x : (typeof detail.x === 'number' ? detail.x : null),
        y: touch && typeof touch.y === 'number' ? touch.y : (typeof detail.y === 'number' ? detail.y : null)
      }
    },

    getXAxisLabel(item, index, barCount) {
      if (this.data.viewMode === 'monthDetail' && barCount > 10) {
        const step = barCount > 25 ? 6 : 5
        const isEdge = index === 0 || index === barCount - 1
        return isEdge || index % step === 0 ? item.date.substring(5) : ''
      }
      if (barCount > 14) {
        const step = barCount > 60 ? 14 : (barCount > 30 ? 7 : 5)
        const dayIndex = index + 1
        return dayIndex % step === 0 ? item.date.substring(5) : ''
      }
      return item.date.substring(5)
    },

    drawTooltip(ctx, info, canvasWidth) {
      const lines = []
      if (info.waterOnlyChart) {
        if (info.waterMl > 0) lines.push(`饮水 ${info.waterMl}ml`)
      } else {
        if (info.breast > 0) lines.push(`母乳 ${info.breast}`)
        if (info.formula > 0) lines.push(`奶粉 ${info.formula}`)
        if (info.breast > 0 && info.formula > 0) lines.push(`奶量 ${info.total}ml`)
        else if (info.total > 0 && !(info.waterMl > 0)) lines.push(`共 ${info.total}ml`)
        if (info.waterMl > 0) lines.push(`饮水 ${info.waterMl}ml`)
      }
      if (!lines.length) return

      const W = 94
      const lineH = 16
      const padY = 6
      const H = lines.length * lineH + padY * 2
      const arrowH = 6
      const gap = 4
      let tx = info.barCenterX - W / 2
      let ty = info.barTopY - arrowH - gap - H
      let showArrow = true
      if (ty < 4) {
        ty = 4
        showArrow = false
      }
      if (tx < 2) tx = 2
      if (tx + W > canvasWidth - 2) tx = canvasWidth - 2 - W

      ctx.fillStyle = 'rgba(50, 50, 50, 0.92)'
      this.roundRect(ctx, tx, ty, W, H, 6, true)

      if (showArrow) {
        const ax = Math.max(tx + 10, Math.min(info.barCenterX, tx + W - 10))
        ctx.beginPath()
        ctx.moveTo(ax - 5, ty + H)
        ctx.lineTo(ax + 5, ty + H)
        ctx.lineTo(ax, ty + H + arrowH)
        ctx.closePath()
        ctx.fill()
      }

      ctx.fillStyle = '#fff'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'top'
      ctx.font = '11px sans-serif'
      lines.forEach((line, idx) => {
        ctx.fillText(line, tx + 8, ty + padY + idx * lineH)
      })
    },

    roundRect(ctx, x, y, w, h, r, fill) {
      const rad = typeof r === 'number' ? { tl: r, tr: r, br: r, bl: r } : r
      const maxR = Math.max(0, Math.min(w / 2, h))
      const tl = Math.min(rad.tl || 0, maxR)
      const tr = Math.min(rad.tr || 0, maxR)
      const br = Math.min(rad.br || 0, maxR, Math.max(0, h - tr))
      const bl = Math.min(rad.bl || 0, maxR, Math.max(0, h - tl))
      ctx.beginPath()
      ctx.moveTo(x + tl, y)
      ctx.lineTo(x + w - tr, y)
      ctx.quadraticCurveTo(x + w, y, x + w, y + tr)
      ctx.lineTo(x + w, y + h - br)
      ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h)
      ctx.lineTo(x + bl, y + h)
      ctx.quadraticCurveTo(x, y + h, x, y + h - bl)
      ctx.lineTo(x, y + tl)
      ctx.quadraticCurveTo(x, y, x + tl, y)
      ctx.closePath()
      if (fill) ctx.fill()
    }
  }
}

module.exports = { createFeedingChartMethods }

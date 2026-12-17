/**
 * Canvas 2D 高清雷达图组件（支持 DPR 缩放，替代已废弃的 Canvas 1.0）
 */
Component({
  properties: {
    items: {
      type: Array,
      value: []
    },
    accentColor: {
      type: String,
      value: '#2F4A73'
    },
    fillColor: {
      type: String,
      value: 'rgba(47, 74, 115, 0.20)'
    }
  },

  observers: {
    'items, accentColor, fillColor'() {
      this.scheduleDraw()
    }
  },

  lifetimes: {
    ready() {
      this._ready = true
      this.scheduleDraw()
    },
    detached() {
      this._ready = false
      this.stopAnimation()
      this._surface = null
    }
  },

  pageLifetimes: {
    hide() {
      this._hidden = true
      if (this._frame != null) this._dirty = true
      this.stopAnimation()
    },
    show() {
      this._hidden = false
      if (this._dirty) this.scheduleDraw()
    },
    resize() { this.scheduleDraw() }
  },

  methods: {
    stopAnimation() {
      if (this._frame != null) this._surface?.canvas.cancelAnimationFrame?.(this._frame)
      this._frame = null
      this._paint = null
    },

    scheduleDraw() {
      this._dirty = true
      if (!this._ready || this._hidden || this._scheduled) return
      this._scheduled = true
      const run = () => {
        this._scheduled = false
        if (!this._ready || this._hidden || !this._dirty) return
        this.draw()
      }
      if (typeof wx.nextTick === 'function') {
        wx.nextTick(run)
      } else {
        setTimeout(run, 16)
      }
    },

    draw() {
      if (this._measuring) return
      this._measuring = true
      const query = wx.createSelectorQuery().in(this)
      query.select('#radarCanvas')
        .fields({ node: true, size: true })
        .exec(res => {
          this._measuring = false
          if (!this._ready || this._hidden) return
          const target = res && res[0]
          if (!target || !target.node) return

          this._dirty = false
          const data = Array.isArray(this.data.items)
            ? this.data.items.filter(item => item && item.value != null)
            : []
          const canvas = target.node
          const width = target.width || 260
          const height = target.height || 260
          const windowInfo = typeof wx.getWindowInfo === 'function'
            ? wx.getWindowInfo()
            : (typeof wx.getSystemInfoSync === 'function' ? wx.getSystemInfoSync() : { pixelRatio: 2 })
          const dpr = Math.min(windowInfo.pixelRatio || 2, 3)

          // 只有尺寸或节点变化才重建画布，同一帧始终读取最新数据。
          this.stopAnimation()
          const prev = this._surface
          if (!prev || prev.canvas !== canvas || prev.width !== width || prev.height !== height || prev.dpr !== dpr) {
            canvas.width = Math.round(width * dpr)
            canvas.height = Math.round(height * dpr)
            const ctx = canvas.getContext('2d')
            if (!ctx) return
            ctx.scale(dpr, dpr)
            this._surface = { canvas, ctx, width, height, dpr }
          }
          const { ctx } = this._surface
          if (data.length < 3) return ctx.clearRect(0, 0, width, height)

          const centerX = width / 2
          const centerY = height / 2
          const radius = Math.min(width, height) * 0.295
          const count = data.length
          const angleStep = (2 * Math.PI) / count
          const axes = data.map((item, i) => {
            const angle = i * angleStep - Math.PI / 2
            const val = Math.max(0, Math.min(Number(item.value) || 0, 100)) / 100
            return { cos: Math.cos(angle), sin: Math.sin(angle), val }
          })

          const gridColors = [
            'rgba(255,255,255,0.92)',
            'rgba(243,246,245,0.78)',
            'rgba(255,255,255,0.92)',
            'rgba(243,246,245,0.78)',
            'rgba(255,255,255,0.92)'
          ]

          const paint = progress => {
            ctx.clearRect(0, 0, width, height)
            for (let level = 5; level >= 1; level--) {
              const levelRadius = (radius * level) / 5
              ctx.beginPath()
              for (let i = 0; i <= count; i++) {
                const { cos, sin } = axes[i % count]
                const x = centerX + levelRadius * cos
                const y = centerY + levelRadius * sin
                if (i === 0) ctx.moveTo(x, y)
                else ctx.lineTo(x, y)
              }
              ctx.closePath()
              ctx.fillStyle = gridColors[level - 1]
              ctx.fill()
            }

            ctx.strokeStyle = 'rgba(180, 194, 188, 0.45)'
            ctx.lineWidth = 0.75
            ;[3, 5].forEach(level => {
              const levelRadius = (radius * level) / 5
              ctx.beginPath()
              for (let i = 0; i <= count; i++) {
                const { cos, sin } = axes[i % count]
                const x = centerX + levelRadius * cos
                const y = centerY + levelRadius * sin
                if (i === 0) ctx.moveTo(x, y)
                else ctx.lineTo(x, y)
              }
              ctx.closePath()
              ctx.stroke()
            })

            ctx.strokeStyle = 'rgba(180, 194, 188, 0.35)'
            for (let i = 0; i < count; i++) {
              const { cos, sin } = axes[i]
              ctx.beginPath()
              ctx.moveTo(centerX, centerY)
              ctx.lineTo(centerX + radius * cos, centerY + radius * sin)
              ctx.stroke()
            }

            ctx.beginPath()
            ctx.fillStyle = this.data.fillColor || 'rgba(47, 74, 115, 0.20)'
            ctx.strokeStyle = this.data.accentColor || '#2F4A73'
            ctx.lineWidth = 2
            for (let i = 0; i <= count; i++) {
              const { val, cos, sin } = axes[i % count]
              const x = centerX + radius * progress * val * cos
              const y = centerY + radius * progress * val * sin
              if (i === 0) ctx.moveTo(x, y)
              else ctx.lineTo(x, y)
            }
            ctx.closePath()
            ctx.fill()
            ctx.stroke()

            ctx.fillStyle = this.data.accentColor || '#2F4A73'
            for (let i = 0; i < count; i++) {
              const { val, cos, sin } = axes[i]
              const x = centerX + radius * progress * val * cos
              const y = centerY + radius * progress * val * sin
              ctx.beginPath()
              ctx.arc(x, y, 3.5, 0, 2 * Math.PI)
              ctx.fill()
            }

            ctx.textAlign = 'center'
            ctx.textBaseline = 'middle'
            for (let i = 0; i < count; i++) {
              const { cos, sin } = axes[i]
              const labelRadius = Math.min(radius + 24, centerY - 16)
              const x = Math.max(32, Math.min(width - 32, centerX + labelRadius * cos))
              const y = centerY + labelRadius * sin

              ctx.fillStyle = '#52615A'
              ctx.font = '10px sans-serif'
              ctx.fillText(String(data[i].label || ''), x, y - 6)

              ctx.fillStyle = this.data.accentColor || '#2F4A73'
              ctx.font = 'bold 12px sans-serif'
              ctx.fillText(String(data[i].value), x, y + 7)
            }
          }

          if (typeof canvas.requestAnimationFrame !== 'function') return paint(1)
          const start = Date.now()
          this._paint = paint
          const frame = () => {
            if (this._paint !== paint || !this._ready || this._hidden) return
            const t = Math.min(1, Math.max(0, (Date.now() - start) / 220))
            paint(1 - Math.pow(1 - t, 3))
            this._frame = t < 1 ? canvas.requestAnimationFrame(frame) : null
            if (t === 1) this._paint = null
          }
          frame()
        })
    }
  }
})

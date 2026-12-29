import { adminService } from '../../services/admin.service'
import { checkinExceptionService } from '../../services/checkin-exception.service'
import { bookingView, retire, runAction, isActive } from '../../view'
import type { CheckinException } from '../../models'
Component({
  data: {
    busy: false,
    actionError: '',
    credential: '',
    sessionId: '',
    booking: null as ReturnType<typeof bookingView> | null,
    dialog: false,
    exceptionOpen: false,
    exceptionReason: '',
    exceptionBusy: false,
    exceptionError: '',
    exceptions: [] as (CheckinException & { createdText: string })[],
    exceptionTotal: 0,
    exceptionPage: 1,
    exceptionLoading: false,
    exceptionListError: '',
  },
  methods: {
    onLoad(query: Record<string, string>) {
      this.setData({ sessionId: query.sessionId || '' })
      void this.loadExceptions()
    },
    async loadExceptions(page = 1) {
      if (this.data.exceptionLoading) return
      this.setData({ exceptionLoading: true, exceptionListError: '' })
      try {
        const result = await checkinExceptionService.page({ page, pageSize: 20, ...(this.data.sessionId ? { sessionId: this.data.sessionId } : {}) })
        if (!isActive(this)) return
        this.setData({
          exceptions: result.items.map(item => ({ ...item, createdText: new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false }) })),
          exceptionTotal: result.total,
          exceptionPage: result.page,
        })
      } catch {
        if (isActive(this)) this.setData({ exceptionListError: '异常记录加载失败' })
      } finally {
        if (isActive(this)) this.setData({ exceptionLoading: false })
      }
    },
    retryExceptions() { void this.loadExceptions(this.data.exceptionPage) },
    previousExceptions() { if (this.data.exceptionPage > 1) void this.loadExceptions(this.data.exceptionPage - 1) },
    nextExceptions() { if (this.data.exceptionPage * 20 < this.data.exceptionTotal) void this.loadExceptions(this.data.exceptionPage + 1) },
    openException() { this.setData({ exceptionOpen: true, exceptionReason: '', exceptionError: '' }) },
    cancelException() { this.setData({ exceptionOpen: false, exceptionReason: '', exceptionError: '' }) },
    inputException(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.setData({ exceptionReason: event.detail.value }) },
    async saveException() {
      const booking = this.data.booking
      if (!booking || this.data.exceptionBusy) return
      const reason = String(this.data.exceptionReason || '').trim()
      if (reason.length < 2) { this.setData({ exceptionError: '请填写异常原因（2—200 字）' }); return }
      this.setData({ exceptionBusy: true, exceptionError: '' })
      try {
        await checkinExceptionService.add(booking.id, reason)
        if (!isActive(this)) return
        this.setData({ exceptionOpen: false, exceptionReason: '' })
        wx.showToast({ title: '异常已记录', icon: 'success' })
        await this.loadExceptions()
      } catch (error) {
        if (!isActive(this)) return
        this.setData({ exceptionError: error instanceof Error ? error.message : '登记失败，请重试' })
      } finally { if (isActive(this)) this.setData({ exceptionBusy: false }) }
    },
    onUnload() {
      retire(this)
    },
    input(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
      if (this.data.busy || this.data.exceptionBusy) return
      this.cancelException()
      this.setData({
        credential: event.detail.value,
        booking: null,
        actionError: '',
      })
    },
    scan() {
      if (this.data.busy || this.data.exceptionBusy) return
      wx.scanCode({
        onlyFromCamera: true,
        scanType: ['qrCode'],
        success: (result) => {
          if (!isActive(this) || this.data.busy || this.data.exceptionBusy) return
          this.setData({ credential: result.result, booking: null })
          void this.lookup(true)
        },
        fail: (result) => {
          if (isActive(this) && !result.errMsg.includes('cancel'))
            this.setData({
              actionError: '无法扫码，请检查相机权限或手动输入预约码',
            })
        },
      })
    },
    async lookup(autoCheckin: unknown = false) {
      if (!this.data.credential.trim() || this.data.busy || this.data.exceptionBusy) return
      this.cancelException()
      this.setData({ booking: null })
      const credential = this.data.credential,
        sessionId = this.data.sessionId
      await runAction(
        this,
        async () => {
          // 展示查询先完成，再执行写入；辅助查询失败不会掩盖已成功签到。
          const found=await adminService.findCredential(credential)
          if (!isActive(this)) return null
          const sessions=[found.admissionSession||await adminService.getSession(found.sessionId)]
          if (!isActive(this)) return null
          let booking = found
          if (sessionId && booking.sessionId !== sessionId)
            throw new Error('该预约不属于当前场次，请返回名单核实')
          if (autoCheckin === true && booking.status === 'reserved')
            booking = await adminService.changeBooking(
              booking.id,
              'checkin',
              booking.version,
            )
          return { booking, sessions }
        },
        (result) => {
          if (!result) return
          const { booking, sessions } = result
          this.setData({ booking: bookingView(booking, sessions) })
          if (autoCheckin === true && booking.status === 'checked_in')
            wx.showToast({ title: '已签到', icon: 'success' })
        },
      )
    },
    ask() {
      if (this.data.booking?.canCheckin && !this.data.busy)
        this.setData({ dialog: true })
    },
    closeDialog() {
      if (!this.data.busy) this.setData({ dialog: false })
    },
    async confirm() {
      const booking = this.data.booking
      if (!booking) return
      await runAction(
        this,
        () =>
          adminService.changeBooking(booking.id, 'checkin', booking.version),
        (value) => {
          this.setData({
            booking: {
              ...booking,
              ...value,
              statusText: '已签到',
              checkedInText: value.checkedInAt
                ? new Date(value.checkedInAt).toLocaleString('zh-CN', {
                    hour12: false,
                  })
                : '暂无签到记录',
              canCheckin: false,
            },
            dialog: false,
          })
          wx.showToast({ title: '签到成功', icon: 'success' })
        },
      )
    },
    next() {
      if (!this.data.busy && !this.data.exceptionBusy) {
        this.cancelException()
        this.setData({
          booking: null,
          credential: '',
          actionError: '',
          dialog: false,
        })
      }
    },
  },
})

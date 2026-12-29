import type { TestSlot } from '../../models/fitness'
import { dateAvailability, toDateKey } from '../../utils/booking-view'
interface Day {key:string;day:string;label:string;tone:string;selected:boolean;disabled:boolean}
Component({
  properties: {slots:Array,selected:String,months:Object,showCapacity:Boolean},
  data: {month:'',observedSelection:'',title:'',cells:[] as Day[],visibleCells:[] as Day[],expanded:false,weekdays:['一','二','三','四','五','六','日'],prevDisabled:true,nextDisabled:true},
  observers: {
    showCapacity() { if(this.data.month)this.renderMonth(this.data.month) },
    'slots,selected,months'(slots:Pick<TestSlot,'date'|'status'|'remaining'>[],selected:string) {
      const selectedMonth=selected?.slice(0,7) || slots[0]?.date.slice(0,7) || toDateKey(Date.now()).slice(0,7)
      const month=selected!==this.data.observedSelection?selectedMonth:this.data.month || selectedMonth
      this.setData({observedSelection:selected})
      this.renderMonth(month)
    },
  },
  methods: {
    renderMonth(month:string) {
      if (!/^\d{4}-\d{2}$/.test(month)) return
      const slots=this.properties.slots as TestSlot[]
      const availability=dateAvailability(slots)
      const year=Number(month.slice(0,4)),index=Number(month.slice(5,7))-1
      const offset=(new Date(year,index,1).getDay()+6)%7, count=new Date(year,index+1,0).getDate()
      const cells:Day[]=Array.from({length:offset},(_,i)=>({key:'blank-'+i,day:'',label:'',tone:'',selected:false,disabled:true}))
      for(let day=1;day<=count;day++) {
        const key=month+'-'+String(day).padStart(2,'0'),state=availability[key]
        cells.push({key,day:String(day),label:this.properties.showCapacity && state?.tone==='available'?'有余量':state?.label || '未开放',tone:state?.tone || 'unavailable',selected:key===this.properties.selected,disabled:!state})
      }
      const months=slots.map(slot=>slot.date.slice(0,7)).sort()
      const selectedIndex=cells.findIndex(cell=>cell.selected)
      const availableIndex=cells.findIndex(cell=>!cell.disabled)
      const weekStart=Math.floor((selectedIndex>=0?selectedIndex:availableIndex>=0?availableIndex:offset)/7)*7
      this.setData({month,title:year+'年'+(index+1)+'月',cells,visibleCells:this.data.expanded?cells:cells.slice(weekStart,weekStart+7),prevDisabled:!(this.properties.months?.first||months[0]) || month<=(this.properties.months?.first||months[0]),nextDisabled:!(this.properties.months?.last||months[months.length-1]) || month>=(this.properties.months?.last||months[months.length-1])})
    },
    toggleExpanded() { this.setData({expanded:!this.data.expanded});this.renderMonth(this.data.month) },
    previous() { if(!this.data.prevDisabled) this.move(-1) },
    next() { if(!this.data.nextDisabled) this.move(1) },
    move(delta:number) {
      const date=new Date(Number(this.data.month.slice(0,4)),Number(this.data.month.slice(5,7))-1+delta,1)
      const month=toDateKey(date.getTime()).slice(0,7);this.renderMonth(month);this.triggerEvent('monthchange',{month})
    },
    select(event:WechatMiniprogram.TouchEvent) {
      const key=String(event.currentTarget.dataset.date)
      if(!this.data.cells.some(cell=>cell.key===key && !cell.disabled)) return
      this.triggerEvent('select',{value:new Date(key+'T00:00:00').getTime()})
    },
  },
})

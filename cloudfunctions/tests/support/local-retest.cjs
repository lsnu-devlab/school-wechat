// 仅本地演示（SPORTS_LOCAL_DEV=1）的补考状态机：模拟 issue #52 尚未上线时后端随成绩下发的补考资格。
// 正式云函数与回归测试不加载本文件；真实字段上线后删除 web-server 的包装即可，页面与翻译层不用改。
const retestStates=['eligible','pending','ineligible','no_session','closed']

function localRetest(status){
  const base={status,reasonText:'',attemptsUsed:0,attemptsLimit:2}
  if(status==='eligible')return {...base,reasonText:'本次体测可申请补测，请在截止前预约'}
  if(status==='pending')return {...base,reasonText:'已预约补测，请按预约时间到场',attemptsUsed:1}
  if(status==='ineligible')return {...base,reasonText:'当前成绩不符合补测条件'}
  if(status==='no_session')return {...base,reasonText:'暂无可预约的补测场次，请稍后再看'}
  return {...base,reasonText:'补测入口已关闭'}
}

/**
 * @param {{enabled?:boolean,forcedState?:string}} options enabled=false 时原样返回（正式后端不走这里）。
 * 返回的 withLocalRetest(group,event,payload) 只跟踪同一登录令牌的请求；状态在内存 Map，仅用于本地演示。
 * 调用 .reset() 清空（测试服务 __reset 时调用）。
 */
function createLocalRetestPreview({enabled=false,forcedState='eligible'}={}){
  const states=new Map()
  function withLocalRetest(group,event,payload){
    if(!enabled)return payload
    const token=String(event&&event.accessToken||'')
    // 演示态只跟踪同一登录令牌的请求；正式后端必须按学生身份查数据库，不能依赖内存状态。
    const stateOf=()=>{
      if(!states.has(token))states.set(token,{selectedReportId:'',pendingReportId:'',pendingBookingId:''})
      return states.get(token)
    }
    if(group==='appointment'&&payload&&payload.success!==false&&payload.data){
      const action=event&&event.action
      if(action==='getSlotBrowser'){
        const query=(event.args&&event.args[0])||{}
        if(query.retestReportId)stateOf().selectedReportId=String(query.retestReportId)
        else if(states.has(token))stateOf().selectedReportId=''
        return payload
      }
      if(action==='createBooking'){
        const state=states.get(token)
        if(state&&state.selectedReportId){
          state.pendingReportId=state.selectedReportId
          state.pendingBookingId=String(payload.data.id||'')
          state.selectedReportId=''
        }
        return payload
      }
      if(['cancelBooking','abandonBooking'].includes(action)){
        const state=states.get(token)
        if(state&&state.pendingBookingId&&state.pendingBookingId===String(payload.data.id||'')){
          state.pendingReportId=''
          state.pendingBookingId=''
        }
      }
      return payload
    }
    if(group!=='fitness'||!['getReport','getReportPage','getReports'].includes(event&&event.action))return payload
    if(!payload||payload.success===false||!payload.data)return payload
    const state=states.get(token)
    const decorate=row=>{
      // 本地预约成功后模拟 #52：同一份报告变成 pending，已用 1 次，并指向真实预约单。
      if(state&&state.pendingBookingId&&state.pendingReportId===String(row.id||'')){
        return {...row,retest:{...localRetest('pending'),status:'pending',pendingBookingId:state.pendingBookingId}}
      }
      const seed=String(row.id||'').split('').reduce((sum,ch)=>sum+ch.charCodeAt(0),0)
      const status=retestStates.includes(forcedState)?forcedState:retestStates[seed%retestStates.length]
      return {...row,retest:localRetest(status)}
    }
    const data=payload.data
    if(Array.isArray(data))return {...payload,data:data.map(decorate)}
    // getReport 也有 items，但那是测试项目；只有分页接口的 items 才是成绩记录。
    if(event.action!=='getReport'&&Array.isArray(data.items))return {...payload,data:{...data,items:data.items.map(decorate)}}
    return {...payload,data:decorate(data)}
  }
  withLocalRetest.reset=()=>states.clear()
  return withLocalRetest
}

module.exports={retestStates,localRetest,createLocalRetestPreview}

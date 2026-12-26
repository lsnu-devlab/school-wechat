const {test}=require('node:test')
const assert=require('node:assert/strict')
const {cloudEventRequest}=require('../dist/.build/cloudfunctions/backend/runtime')
const {envelope}=require('../dist/.build/cloudfunctions/backend/validation')

test('云调用平台注入字段不进入业务信封，登录参数保持两个位置参数',()=>{
  // 微信小程序 wx.cloud.callFunction 会在 event 顶层附加平台字段（userInfo/openid/appid 等）。
  const event={action:'login',args:['student03','123456'],userInfo:{appId:'wx10df80d6d2eb526a',openId:'test'},openid:'test',appid:'wx10df80d6d2eb526a',unionid:'test-union'}
  const {userInfo,...unfiltered}=event
  assert.throws(()=>envelope(unfiltered),/请求参数/)
  const request=cloudEventRequest(event)
  assert.deepEqual(request,{action:'login',args:['student03','123456']})
  const parsed=envelope(request)
  assert.equal(parsed.action,'login')
  assert.equal(parsed.args.length,2)
  // 业务字段仍按原样保留给下发校验（缺少 accessToken 等由后续鉴权处理）。
  assert.deepEqual(cloudEventRequest({action:'getSession',args:[],accessToken:'token'}),{action:'getSession',args:[],accessToken:'token'})
})

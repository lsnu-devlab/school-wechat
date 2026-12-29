import {wechatCapabilities} from '../config/wechat-capabilities'
import type {SubscriptionScene} from '../../shared/wechat-capabilities'
import {arrivalAssessment} from '../domain/arrival'
export const wechatCapabilityService={
 availability(){
  const {templates,locationEnabled,venue}=wechatCapabilities
  const reminder=Boolean(templates.appointment_reminder)
  const changes=Boolean(templates.session_changed)
  const results=Boolean(templates.results_published)
  const location=locationEnabled && Boolean(venue)
  return {reminder,changes,results,location,visible:reminder||changes||results||location}
 },
 // Call synchronously from a user's tap; never defer the platform prompt behind a request.
 subscribe(scene:SubscriptionScene):Promise<'accept'|'reject'|'ban'>{
  const template=wechatCapabilities.templates[scene]
  if(!template)return Promise.reject(new Error('订阅提醒尚未开通'))
  return new Promise((resolve,reject)=>wx.requestSubscribeMessage({tmplIds:[template],success:r=>{
   const decision=r[template]
   if(decision==='accept'||decision==='reject'||decision==='ban')resolve(decision)
   else reject(new Error('未取得订阅授权，请重试'))
  },fail:()=>reject(new Error('订阅授权未完成，请检查微信设置'))}))
 },
 async arrival(){
  const fence=wechatCapabilities.venue
  if(!wechatCapabilities.locationEnabled||!fence)throw new Error('场馆位置辅助尚未开通')
  const agreed=await new Promise<boolean>((resolve,reject)=>wx.showModal({title:'使用当前位置',content:'仅获取本次位置，用于判断是否到达体测场馆。位置判断不代替教师现场签到。',confirmText:'同意并继续',success:r=>resolve(r.confirm),fail:()=>reject(new Error('位置授权未完成'))}))
  if(!agreed)throw new Error('未同意获取位置')
  // The platform privacy consent must complete before invoking the location API.
  if(typeof wx.requirePrivacyAuthorize!=='function')throw new Error('当前微信版本不支持隐私授权，请更新微信')
  await new Promise<void>((resolve,reject)=>wx.requirePrivacyAuthorize({success:()=>resolve(),fail:()=>reject(new Error('请先同意位置相关隐私授权'))}))
  const sample=await new Promise<WechatMiniprogram.GetLocationSuccessCallbackResult>((resolve,reject)=>wx.getLocation({type:'gcj02',success:resolve,fail:()=>reject(new Error('未能获取位置，请检查位置权限与手机定位'))}))
  return arrivalAssessment({latitude:sample.latitude,longitude:sample.longitude,accuracy:sample.accuracy,capturedAt:Date.now()},fence)
 },
}

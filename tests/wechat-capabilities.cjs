const assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('../cloudfunctions/node_modules/typescript')
require.extensions['.ts']=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,file)
const {wechatCapabilities:c}=require('../miniprogram/config/wechat-capabilities.ts'),{wechatCapabilityService:s}=require('../miniprogram/services/wechat-capabilities.service.ts'),{arrivalAssessment:a}=require('../miniprogram/domain/arrival.ts')
async function main(){
 let calls=0,locationCalls=0,privacyCalls=0
 global.wx={requestSubscribeMessage(o){calls++;o.success({template:'reject'})},showModal(o){o.success({confirm:false})},requirePrivacyAuthorize(o){privacyCalls++;o.fail()},getLocation(){locationCalls++}}
 await assert.rejects(s.subscribe('appointment_reminder'),/尚未开通/);assert.equal(calls,0)
 assert.deepEqual(s.availability(),{reminder:false,changes:false,results:false,location:false,visible:false})
 c.templates.appointment_reminder='template'
 assert.deepEqual(s.availability(),{reminder:true,changes:false,results:false,location:false,visible:true})
 assert.equal(await s.subscribe('appointment_reminder'),'reject');assert.equal(calls,1)
 await assert.rejects(s.arrival(),/尚未开通/);assert.equal(locationCalls,0)
 c.locationEnabled=true
 assert.equal(s.availability().location,false)
 c.venue={latitude:29,longitude:103,radiusMeters:200,maxAccuracyMeters:50}
 assert.equal(s.availability().location,true)
 await assert.rejects(s.arrival(),/未同意/);assert.equal(privacyCalls,0)
 wx.showModal=o=>o.success({confirm:true});await assert.rejects(s.arrival(),/隐私授权/);assert.equal(locationCalls,0)
 wx.requirePrivacyAuthorize=o=>o.success();wx.getLocation=o=>{locationCalls++;o.success({latitude:29,longitude:103,accuracy:10})}
 assert.equal((await s.arrival()).status,'inside');assert.equal(locationCalls,1)
 const now=Date.now(),sample={latitude:29,longitude:103,accuracy:10,capturedAt:now}
 assert.equal(a({...sample,latitude:30},c.venue,now).status,'outside')
 assert.equal(a({...sample,accuracy:100},c.venue,now).status,'uncertain')
 assert.throws(()=>a({...sample,capturedAt:now-61000},c.venue,now),/过期/)
 assert.throws(()=>a({...sample,latitude:NaN},c.venue,now),/无效/)
 console.log('PASS 授权按能力隔离、未配置不调用、拒绝隐私不定位、距离/精度/过期校验')
}
main().catch(e=>{console.error(e);process.exitCode=1})

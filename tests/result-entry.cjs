const assert=require('node:assert/strict')
const fs=require('node:fs')
exports.run=async()=>{
 let definition;global.Component=value=>definition=value
 const file='../miniprogram/pages/results/results.ts';delete require.cache[require.resolve(file)];require(file);delete global.Component
 const page={data:JSON.parse(JSON.stringify(definition.data)),setData(value){Object.assign(this.data,value)}}
 for(const [key,fn] of Object.entries(definition.methods))page[key]=fn.bind(page)
 const oldWx=global.wx,calls=[],notices=[]
 global.wx={...oldWx,navigateTo:options=>calls.push(options),showToast:options=>notices.push(options.title)}
 try{
  page.goAnalysis();assert.equal(calls.length,0);assert.equal(notices.length,1)
  page.data.selected={id:'report/a'};page.goAnalysis();page.goAdvice();page.goDetail()
  assert.equal(calls[0].url,'/analysis/pages/analysis/analysis?reportId=report%2Fa')
  assert.equal(calls[1].url,'/analysis/pages/advice/advice?reportId=report%2Fa')
  assert.equal(calls[2].url,'/pages/result-detail/result-detail?reportId=report%2Fa','成绩页应能进入详情页查看完整成绩')
  assert(fs.readFileSync('miniprogram/pages/results/results.wxml','utf8').includes('bind:tap="goDetail"'))
  const app=JSON.parse(fs.readFileSync('miniprogram/app.json','utf8'))
  for(const call of calls.slice(0,2)){const route=call.url.split('?')[0].slice(1);assert(app.subPackages.some(pack=>pack.pages.some(p=>pack.root+'/'+p===route)))}
  assert(app.pages.includes('pages/result-detail/result-detail'),'详情页必须注册在主包中')
  const originalError=console.error;console.error=()=>{}
  try{calls[0].fail({errMsg:'navigateTo:fail page limit exceed'});assert(notices.at(-1).includes('层级'))}finally{console.error=originalError}
  console.log('PASS 成绩入口：选中记录参数、分析/建议分包路由及失败提示')
 }finally{global.wx=oldWx}
}

import {randomUUID} from 'node:crypto'
import {diagnostic} from '../core/diagnostics'
import cloudbase from '@cloudbase/node-sdk'
import { createPoolFromEnv } from './config'
import { createBackend, type WechatIdentity } from './index'
import { failure, BusinessError } from '../core/errors'
import { object } from './validation'
import { createCloudBaseProvider } from './cloudbase-auth'
import { createUserManager } from './cloudbase-users'
let backend: ReturnType<typeof createBackend> | undefined
export function platformProviderFromEnv() {
  const envId=process.env.TCB_ENV
  if(!envId)throw new BusinessError('BACKEND_NOT_CONFIGURED','尚未配置 CloudBase Auth 环境')
  return createCloudBaseProvider({
    baseUrl:process.env.CLOUDBASE_AUTH_BASE_URL||`https://${envId}.api.tcloudbasegateway.com/auth/v1`,
    clientId:process.env.CLOUDBASE_AUTH_CLIENT_ID||envId,
  },createUserManager(envId))
}
function configuredBackend() {
  if(backend)return backend
  const connection=process.env.DATABASE_URL,key=process.env.CREDENTIAL_KEY,scope=process.env.SCHOOL_SCOPE,envId=process.env.TCB_ENV
  if(!connection||!key||!scope||!envId||!/^[a-f0-9]{64}$/i.test(key))throw new BusinessError('BACKEND_NOT_CONFIGURED','后端尚未配置数据库或 CloudBase Auth 环境')
  const pool=createPoolFromEnv()
  const provider=platformProviderFromEnv()
  backend=createBackend(pool,{scope,credentialKey:key},provider)
  return backend
}
function wechatIdentity():WechatIdentity|undefined {
  if(!process.env.TCB_ENV)return undefined
  const identity=cloudbase.init({env:process.env.TCB_ENV}).auth().getUserInfo()
  if(!identity.openId||!identity.appId)return undefined
  if(!process.env.WECHAT_APP_ID||identity.appId!==process.env.WECHAT_APP_ID)throw new BusinessError('FORBIDDEN','微信应用未获学校授权')
  return {appId:identity.appId,openId:identity.openId}
}
const PLATFORM_ENVELOPE_KEYS=['action','args','accessToken','impersonationId'] as const
/** 微信云调用会在 event 顶层注入 openid/appid/userInfo 等平台字段；
 *  非 HTTP 调用只取业务信封字段，避免被严格参数校验误判。HTTP 网关保持完整校验。 */
export function cloudEventRequest(payload:Record<string,unknown>):Record<string,unknown>{
  const request:Record<string,unknown>={}
  for(const key of PLATFORM_ENVELOPE_KEYS)if(payload[key]!==undefined)request[key]=payload[key]
  return request
}
export async function invoke(group:string,event:unknown,_context:unknown) {
  const requestId=randomUUID(),started=Date.now()
  let success=false,code='UNFINISHED'
  let isHttp=false
  try{
    const raw=object(event)
    isHttp=typeof raw.httpMethod==='string'
    if(isHttp&&raw.httpMethod==='OPTIONS'){success=true;code='PREFLIGHT';return http(null,204,requestId)}
    if(isHttp&&raw.httpMethod!=='POST'){code='INVALID_ARGUMENT';return http(failure(new BusinessError('INVALID_ARGUMENT','仅支持 POST 请求')),405,requestId)}
    const body=isHttp?JSON.parse(raw.isBase64Encoded?Buffer.from(String(raw.body),'base64').toString('utf8'):String(raw.body||'{}')):raw
    const payload=object(body)
    // userInfo 等是 CloudBase 附加字段，但绝不用于权限决策；云调用平台附加字段不进入业务信封。
    const {userInfo:_platformUserInfo,...incoming}=payload
    const request=isHttp?incoming:cloudEventRequest(incoming)
    if(isHttp){
      const headers=raw.headers&&typeof raw.headers==='object'?raw.headers as Record<string,unknown>:{}
      const authorization=headers.authorization||headers.Authorization
      if(authorization!==undefined){
        const match=typeof authorization==='string'?/^Bearer (\S+)$/i.exec(authorization):null
        if(!match||(request.accessToken&&request.accessToken!==match[1]))throw new BusinessError('INVALID_ARGUMENT','认证请求头有误')
        request.accessToken=match[1]
      }
    }
    const app=configuredBackend()
    const identity=!isHttp&&group==='auth'&&request.action==='login'?wechatIdentity():undefined
    const result=await app.dispatch(group,request,identity)
    success=result.success;code=result.success?'OK':result.error.code
    return isHttp?http(result,200,requestId):result
  }catch(error){
    if(!(error instanceof BusinessError))diagnostic('cloud_request_failed',error,{requestId,durationMs:Date.now()-started})
    const result=failure(error instanceof SyntaxError?new BusinessError('INVALID_ARGUMENT','请求 JSON 格式有误'):error)
    code=result.success?'INTERNAL_ERROR':result.error.code
    return isHttp?http(result,200,requestId):result
  }finally{console.info(JSON.stringify({event:'cloud_request',requestId,group,success,code,durationMs:Date.now()-started}))}
}
function http(result:unknown,statusCode=200,requestId?:string){
  return {statusCode,headers:{
    'content-type':'application/json; charset=utf-8',
    ...(requestId?{'x-request-id':requestId}:{}),
    ...(process.env.CORS_MODE==='direct'&&process.env.ALLOWED_ORIGIN?{'access-control-allow-origin':process.env.ALLOWED_ORIGIN}:{}),
    'access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'content-type, authorization',
  },body:result===null?'':JSON.stringify(result)}
}

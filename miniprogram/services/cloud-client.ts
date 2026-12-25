import { backendConfig, getLocalBackendUrl } from '../config/backend'
import { ServiceError } from './service-error'
const viewKey=()=> 'fitness-impersonation-v1'+(getLocalBackendUrl()?':local':'')
export interface ImpersonationView {id:string;username:string;roles:string[];student:boolean;expiresAt:number}
export function getImpersonation():ImpersonationView|null {const v=wx.getStorageSync(viewKey());return v&&typeof v.id==='string'&&typeof v.username==='string'&&typeof v.expiresAt==='number'?v:null}
export function saveImpersonation(value:ImpersonationView){wx.setStorageSync(viewKey(),value)}
export function clearImpersonation(){wx.removeStorageSync(viewKey())}
const sessionKey = ()=> 'fitness-cloudbase-session-v1'+(getLocalBackendUrl()?':local':'')
export interface PlatformSession { uid?: string; accessToken: string; refreshToken: string; expiresAt: number;roles?:string[] }
let refreshTask: Promise<string> | null = null
export function getPlatformSession(): PlatformSession | null {
  try {
    const value: unknown = wx.getStorageSync(sessionKey())
    if (!value || typeof value !== 'object') return null
    const session = value as Partial<PlatformSession>
    return typeof session.accessToken === 'string' && typeof session.refreshToken === 'string' &&
      typeof session.expiresAt === 'number' && Number.isFinite(session.expiresAt) ? session as PlatformSession : null
  } catch { return null }
}
export function getAccessToken(): string { return getPlatformSession()?.accessToken || '' }
export function savePlatformSession(session: PlatformSession) {
  if (!session.accessToken || !session.refreshToken || !Number.isFinite(session.expiresAt)) throw new Error('平台登录响应异常')
  wx.setStorageSync(sessionKey(), { uid: session.uid || getPlatformSession()?.uid || '', accessToken: session.accessToken, refreshToken: session.refreshToken, expiresAt: session.expiresAt,roles:session.roles })
}
export function clearPlatformSession() { clearImpersonation();wx.removeStorageSync(sessionKey()) }
async function send<T>(name: string, action: string, args: unknown[], token: string,asOwner=false): Promise<T> {
  const localUrl = getLocalBackendUrl()
  if (!localUrl && !backendConfig.cloudEnvId) throw new ServiceError('BACKEND_NOT_CONFIGURED', '学校服务尚未配置，请联系管理员')
  const data = { action, args, ...(!asOwner&&getImpersonation() && !(name==='auth'&&['login','refresh','logout','startImpersonation','endImpersonation'].includes(action)) ? {impersonationId:getImpersonation()!.id}:{}), ...(token ? { accessToken: token } : {}) }
  let result: unknown
  try {
    if (localUrl) {
      if (!['auth','appointment','checkin','fitness','admin'].includes(name)) throw new Error('未知本地接口')
      result = await new Promise<unknown>((resolve,reject)=>wx.request({
        url: (name==='fitness'&&['getMyAnalysis','getMyAdvice','getAdviceStatus'].includes(action)?backendConfig.localAnalysisPreviewUrl:localUrl)+'/'+name, method: 'POST', data,
        header: {'content-type':'application/json'}, timeout: 30000,
        success(response) { if(response.statusCode===200) resolve(response.data); else reject(new Error('本地服务响应异常')) },
        fail: reject,
      }))
    } else {
      const response = await wx.cloud.callFunction({
      name, config: { env: backendConfig.cloudEnvId },
      data,
    })
    result = response.result
    }
  } catch { throw new ServiceError('NETWORK_ERROR', localUrl ? '本地服务未连接，请在项目目录运行 npm run dev:local' : '暂时无法连接学校服务，请稍后重试') }
  const response = result as { success?: boolean; data?: T; error?: { code?: string; message?: string; details?: unknown } } | null
  if (response && response.success === true) return response.data as T
  const code = response?.error?.code || 'INTERNAL_ERROR'
  if (code === 'UNAUTHENTICATED' && getAccessToken() === token) clearPlatformSession()
  throw new ServiceError(code, response?.error?.message || '服务返回异常，请稍后重试', response?.error?.details)
}
async function accessToken(): Promise<string> {
  const session = getPlatformSession()
  if (!session) return ''
  if (session.expiresAt > Date.now() + 30000) return session.accessToken
  if (!refreshTask) {
    const current = session
    const work = send<PlatformSession>('auth', 'refresh', [current.refreshToken], '').then(result => {
      if (getPlatformSession()?.refreshToken !== current.refreshToken) throw new ServiceError('UNAUTHENTICATED', '登录状态已切换，请重试')
      savePlatformSession(result)
      return result.accessToken
    }).catch(error => {
      if (error instanceof ServiceError && error.code === 'UNAUTHENTICATED' && getPlatformSession()?.refreshToken === current.refreshToken) clearPlatformSession()
      throw error
    })
    refreshTask = work
    void work.finally(() => { if (refreshTask === work) refreshTask = null }).catch(() => {})
  }
  return refreshTask
}
export async function callCloud<T>(name: string, action: string, args: unknown[] = [], tokenOverride?: string): Promise<T> {
  const unauthenticated = name === 'auth' && ['login', 'refresh'].includes(action)
  const token = tokenOverride !== undefined ? tokenOverride : unauthenticated ? '' : await accessToken()
  // 仅提前刷新令牌，不在写操作失败后盲目重放请求。
  return send<T>(name, action, args, token)
}
// 只查询原登录身份，不混入学生代入角色；权限仍由服务端验证平台 Token。
export async function getOwnerSession():Promise<{roles:string[]}>{
  return send('auth','getSession',[],await accessToken(),true)
}
let controlCache:{token:string;at:number;value?:{roles:string[]};pending?:Promise<{roles:string[]}>}|undefined
// 仅控制返回按钮显示；真正返回、选择视图及所有业务操作仍重新校验权限。
export async function getOwnerControlSession():Promise<{roles:string[]}>{
  const session=getPlatformSession(),token=session?.accessToken||''
  if(!token)return {roles:[]}
  if(session?.roles&&!session.roles.includes('super_administrator'))return {roles:session.roles}
  if(controlCache?.token===token){if(controlCache.pending)return controlCache.pending;if(controlCache.value&&Date.now()-controlCache.at<60000)return controlCache.value}
  const entry={token,at:Date.now()} as NonNullable<typeof controlCache>;controlCache=entry
  entry.pending=getOwnerSession().then(value=>{entry.value=value;const current=getPlatformSession();if(current?.accessToken===token)wx.setStorageSync(sessionKey(),{...current,roles:value.roles});return value}).finally(()=>{entry.pending=undefined})
  return entry.pending
}


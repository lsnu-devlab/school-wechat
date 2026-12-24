import { computed, ref, watch } from 'vue'
import { access } from '../services/auth'
import { CAMPUSES, isCampus } from '../../../shared/campus'

const STORAGE_KEY = 'fitness-admin-campus-filter-v1'
function readStored(): string {
  try {
    return typeof sessionStorage === 'undefined' ? '' : sessionStorage.getItem(STORAGE_KEY) || ''
  } catch {
    return ''
  }
}
function store(value: string) {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(STORAGE_KEY, value)
  } catch {
    /* 浏览器禁用存储时只保留本次内存选择。 */
  }
}
const choice = ref(readStored())
let hadAccess = false
// 登录/恢复身份后校验已保存选择；权限收回、切换账号或退出时回到当前账号可选范围。
watch(access, (current) => {
  if (!current) {
    if (hadAccess) {
      choice.value = ''
      store('')
    }
    hadAccess = false
    return
  }
  hadAccess = true
  if (current.level === 'college') choice.value = isCampus(current.campus) ? current.campus : ''
  else if (current.level === 'school') {
    if (choice.value && !isCampus(choice.value)) choice.value = ''
  } else choice.value = ''
  store(choice.value)
}, { immediate: true })

/** 当前生效的校区范围：学校管理员取记住的选择（空为全部），学院管理员固定本院校区。 */
export const campusFilter = computed(() => {
  const current = access.value
  if (current?.level === 'college') return isCampus(current.campus) ? current.campus : ''
  if (current?.level === 'school') return isCampus(choice.value) ? choice.value : ''
  return ''
})

export const campusOptions = computed<{ value: string; label: string }[]>(() => {
  const current = access.value
  if (current?.level === 'school') return [{ value: '', label: '全部校区' }, ...CAMPUSES.map(campus => ({ value: campus, label: campus }))]
  if (current?.level === 'college' && isCampus(current.campus)) return [{ value: current.campus, label: current.campus }]
  return []
})

export function setCampus(value: unknown) {
  if (access.value?.level !== 'school') return
  const next = typeof value === 'string' && isCampus(value) ? value : ''
  choice.value = next
  store(next)
}

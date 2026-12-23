<script setup lang="ts">
import { onActivated, onDeactivated, reactive, ref } from 'vue'
import { managementService as api } from '../services/management'
import type { SchoolAccount } from '../../../shared/administration'
import { useResource, useMutation } from '../composables/resource'
import ResourceError from '../components/ResourceError.vue'
import {collegePermissions,permissionLabels,type CollegePermission,type AccountAccessInput} from '../../../shared/access'
import {CAMPUSES} from '../../../shared/campus'
defineOptions({name:'AccountsPage'})
defineEmits<{navigate:[value:string]}>()
const page=ref(1),search=ref('')
const kind=ref<'managers'|'students'>('managers')
const {data,loading,error,refresh}=useResource(()=>api.getAccounts({page:page.value,pageSize:20,search:search.value,kind:kind.value}),{items:[] as SchoolAccount[],total:0,page:1,pageSize:20})
const {busy,actionError,run}=useMutation()
const visible=ref(false),target=ref<SchoolAccount|null>(null),operation=ref('provision')
const form=reactive({username:'',password:'',studentNo:'',role:'' as AccountAccessInput['role']|'',uid:'',college:'',campus:'',permissions:[] as CollegePermission[]})
const colleges=ref<string[]>([])
const columns=[{colKey:'username',title:'学校账号',width:140,ellipsis:true},{colKey:'studentName',title:'学生',width:90,ellipsis:true},{colKey:'uid',title:'平台 UID',width:160,ellipsis:true},{colKey:'roles',title:'角色与权限',width:250},{colKey:'disabled',title:'状态',width:70},{colKey:'actions',title:'操作',width:300}]
function open(action:string,row?:SchoolAccount){
 operation.value=action;target.value=row||null
 Object.assign(form,{username:'',password:'',studentNo:'',role:row?.roles.find(r=>r!=='super_administrator')||(action==='provision'&&kind.value==='managers'?'college_administrator':''),uid:'',college:row?.access?.college||'',campus:row?.access?.campus||'',permissions:[...(row?.access?.permissions||['students.view','reports.view'])]})
 actionError.value='';visible.value=true
 if(action==='provision'||action==='access')void api.getColleges().then(result=>{colleges.value=result.map(row=>row.name)}).catch(error=>{actionError.value=error instanceof Error?error.message:'无法加载学院，请重试'})
}
function close(){if(!busy.value){visible.value=false;form.password=''}}
async function submit(){
 const row=target.value
 const success=await run(async()=>{
   if(['provision','access'].includes(operation.value)&&form.role==='checkin_staff'&&!form.campus)throw new Error('请选择负责校区')
   if(operation.value==='provision'){
     const students=form.studentNo?(await api.getAccountStudentPage({page:1,pageSize:100,search:form.studentNo})).items:[]
     const person=students.find(s=>s.studentNo===form.studentNo.trim())
     if(form.studentNo&&!person)throw new Error('学号未在学生名单中，请先导入名单')
     await api.provisionAccount({username:form.username,password:form.password,...(person?{studentId:person.id}:{}),...(form.role?{role:form.role}:{}),...(form.role==='college_administrator'?{college:form.college,permissions:[...form.permissions]}:{}),...(form.role==='checkin_staff'?{campus:form.campus as AccountAccessInput['campus']}:{})})
   }
   else if(row&&operation.value==='access')await api.setAccountAccess({accountId:row.id,version:row.version,role:form.role||null,...(form.role==='college_administrator'?{college:form.college,permissions:[...form.permissions]}:{}),...(form.role==='checkin_staff'?{campus:form.campus as AccountAccessInput['campus']}:{})})
   else if(row&&operation.value==='link')await api.linkAccount(row.id,form.uid,row.version)
   else if(row&&operation.value==='reset')await api.resetPassword(row.id,form.password)
   else if(row)await api.setDisabled(row.id,!row.disabled,row.version)
 })
 form.password=''
 if(success){visible.value=false;await refresh()}
}
onActivated(refresh)
onDeactivated(()=>{visible.value=false;form.password=''})
</script>
<template>
 <div class="page-heading"><div><h1>账号管理</h1><p class="subtitle">系统管理员统一维护账号、角色、学院范围和数据权限</p></div><t-button @click="open('provision')">预录账号</t-button></div>
 <ResourceError :error="error" @retry="refresh" />
 <section class="panel"><div class="toolbar"><t-select v-model="kind" aria-label="账号类型" @change="page=1;refresh()"><t-option value="managers" label="管理员账号"/><t-option value="students" label="学生账号"/></t-select><t-input v-model="search" placeholder="搜索账号、学号、姓名" @enter="page=1;refresh()"/><t-button @click="page=1;refresh()">查询</t-button></div>
 <t-table row-key="id" :data="data.items" :columns="columns" :loading="loading">
 <template #roles="{row}"><div class="account-role-line"><span>{{row.roles.includes('super_administrator')?'系统管理员':row.roles.map((r:string)=>r==='administrator'?'学校管理员':r==='college_administrator'?'学院管理员':'现场签到人员').join('、') || '学生'}}</span><t-tooltip v-if="row.access?.level==='college'" :content="row.access.permissions.map((p:CollegePermission)=>permissionLabels[p]).join('、') || '未授予数据权限'"><t-tag tabindex="0" variant="light" theme="primary" size="small">{{row.access.permissions.length}} 项权限</t-tag></t-tooltip></div><t-tooltip v-if="row.access?.level==='college'" :content="row.access.college || '未设置学院'"><span class="account-college" tabindex="0">{{row.access.college || '未设置学院'}}</span></t-tooltip><span v-if="row.access?.level==='staff'" class="account-college">{{row.access.campus || '未分配校区'}}</span></template><template #disabled="{row}">{{row.disabled?'停用':'启用'}}</template>
 <template #actions="{row}"><t-button v-if="!row.roles.includes('super_administrator')" variant="text" @click="open('access',row)">分配权限</t-button><t-button variant="text" @click="open('link',row)">关联 UID</t-button><t-button variant="text" @click="open('reset',row)">重置密码</t-button><t-button variant="text" @click="open('toggle',row)">{{row.disabled?'启用':'停用'}}</t-button></template></t-table>
 <t-pagination v-model:current="page" :total="data.total" :page-size="20" :show-page-size="false" @change="refresh"/>
 </section>
 <t-dialog :visible="visible" :header="operation==='access'?'分配管理权限':operation==='provision'?'预录学校账号':operation==='link'?'关联平台 UID':operation==='reset'?'重置密码':'变更账号状态'" :confirm-loading="busy" :close-on-overlay-click="false" @close="close" @confirm="submit">
 <t-alert v-if="actionError" theme="error" :message="actionError"/>
 <t-form label-align="top">
 <template v-if="operation==='provision'"><t-form-item label="学校账号"><t-input v-model="form.username" placeholder="填写学校账号"/></t-form-item><t-form-item label="学生学号"><t-input v-model="form.studentNo" placeholder="填写学校预录学号，教师账号可留空"/></t-form-item></template>
 <template v-if="['provision','access'].includes(operation)"><p v-if="operation==='access'">账号：{{target?.username}}</p><t-form-item label="管理角色"><t-select v-model="form.role"><t-option value="" label="学生账号"/><t-option value="checkin_staff" label="现场签到人员"/><t-option value="college_administrator" label="学院管理员"/><t-option value="administrator" label="学校管理员"/></t-select></t-form-item>
 <template v-if="form.role==='college_administrator'"><t-form-item label="所属学院"><t-select v-model="form.college" filterable placeholder="选择账号所属学院"><t-option v-for="name in colleges" :key="name" :value="name" :label="name"/></t-select></t-form-item><t-form-item label="本院数据权限"><t-checkbox-group v-model="form.permissions"><t-checkbox v-for="permission in collegePermissions" :key="permission" :value="permission">{{permissionLabels[permission]}}</t-checkbox></t-checkbox-group></t-form-item><p>学院账号严格限于所属学院；导出成绩需同时勾选查看成绩。清空权限可撤销数据访问。</p></template>
 <template v-if="form.role==='checkin_staff'"><t-form-item label="负责校区"><t-select v-model="form.campus" placeholder="选择负责校区"><t-option v-for="campus in CAMPUSES" :key="campus" :value="campus" :label="campus"/></t-select></t-form-item><p>现场签到人员按「人 × 校区」分配，负责一个校区，不能跨两个校区。</p></template>
 <p v-if="form.role==='administrator'">学校管理员可管理全校体测业务；账号授权、模型配置和访问日志由系统管理员维护。</p></template>
 <t-form-item v-if="['provision','reset'].includes(operation)" label="新密码"><t-input v-model="form.password" type="password" autocomplete="new-password" placeholder="10至32位，至少包含三类字符"/></t-form-item>
 <t-form-item v-if="operation==='link'" label="已核验的平台 UID"><t-input v-model="form.uid"/></t-form-item>
 <p v-if="operation==='link'">关联不会改变账号启停状态；需要启用时请单独操作。</p>
 <p v-if="operation==='toggle'">确认{{target?.disabled?'启用':'停用'}}账号 {{target?.username}}？</p>
 </t-form></t-dialog>
</template>
<style scoped>
.account-role-line { display:flex; align-items:center; gap:8px; white-space:nowrap; }
.account-college { display:block; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-top:4px; color:var(--td-text-color-secondary); font-size:12px; }
</style>

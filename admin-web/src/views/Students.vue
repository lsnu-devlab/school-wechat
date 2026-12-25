<script setup lang="ts">
import RefreshButton from '../components/RefreshButton.vue'
import { onDeactivated } from 'vue'
onDeactivated(() => {
  edit.value = false
  importDialog.value = false
})
defineOptions({ name: 'StudentsPage' })
import { computed, onActivated, reactive, ref, watch } from 'vue'
import { DownloadIcon, UploadIcon, EditIcon } from 'tdesign-icons-vue-next'
import {managementService} from '../services/management'
import { adminService } from '../services/admin'
import type { AdminStudent } from '../services/admin'
import { useResource, useMutation } from '../composables/resource'
import { downloadCsv, fileFromEvent } from '../utils/files'
import { parseCsv } from '../../../miniprogram/admin/services/csv'
import ResourceError from '../components/ResourceError.vue'
import {access,schoolAccess} from '../services/auth'
import {campusOfCollege,isCampus} from '../../../shared/campus'

defineEmits<{ navigate: [value: string] }>()
const current=ref(1),className=ref(''),classesOpen=ref(false),classPage=ref(1),classSearch=ref('')
const classes=useResource(()=>managementService.getStudentClassPage({page:classPage.value,pageSize:20,search:classSearch.value,...(college.value==='all'?{}:{college:college.value})}),{items:[] as {college:string;className:string;students:number}[],total:0})
function openClasses(){classesOpen.value=true;classPage.value=1;classSearch.value='';void classes.refresh()}
function pickClass(row:{college:string;className:string}){college.value=row.college;className.value=row.className;classesOpen.value=false}
const {data,loading,error,refresh}=useResource(()=>managementService.getStudentPage({page:current.value,pageSize:20,search:search.value,className:className.value,...(college.value==='all'?{}:{college:college.value})}),{items:[] as AdminStudent[],total:0,colleges:[] as string[]})
const {data:collegeDirectory,error:collegeError,refresh:refreshColleges}=useResource(()=>schoolAccess.value?managementService.getColleges():Promise.resolve([]),[] as import('../../../shared/colleges').College[])
const { busy, actionError, run } = useMutation()
const search = ref(''),
  college = ref('all'),
  selected = ref<Array<string | number>>([]),
  edit = ref(false),
  fileInput = ref<HTMLInputElement | null>(null),
  importDialog = ref(false),
  incoming = ref(''),
  filename = ref('')
watch(college,()=>{className.value='';classPage.value=1;classesOpen.value=false},{flush:'sync'})
const patch = reactive({ college: '', className: '',major:'' })
watch([search, college,className], () => {
  selected.value = []
  current.value=1
  void refresh()
})
const colleges=computed(()=>schoolAccess.value?collegeDirectory.value.map(row=>row.name):data.value.colleges)
const list=computed(()=>data.value.items)
const preview = computed(() => {
  try {
    const table = parseCsv(incoming.value)
    const header = (table[0] || []).map((value) => value.trim())
    const majorIndex = header.indexOf('专业'), campusIndex = header.indexOf('校区')
    return table.slice(1).map((row, i) => {
      const listed = campusIndex >= 0 ? (row[campusIndex] || '').trim() : ''
      const resolved = listed || campusOfCollege(row[4]) || ''
      return {
        id: i,
        studentNo: row[0],
        name: row[1],
        sex: row[2],
        year: row[3],
        college: row[4],
        className: row[5],
        major: majorIndex >= 0 ? row[majorIndex] || '' : '',
        campus: listed && !isCampus(listed) ? `${listed}（无效）` : resolved || '待核对',
      }
    })
  } catch {
    return []
  }
})
const pagination=computed(()=>({current:current.value,pageSize:20,total:data.value.total,showPageSize:false}))
function changePage(value:{current:number}){current.value=value.current;selected.value=[];void refresh()}
const columns = [
  { colKey: 'row-select', type: 'multiple' as const, width: 46 },
  { colKey: 'studentNo', title: '学号', width: 145 },
  { colKey: 'name', title: '姓名', width: 110 },
  { colKey: 'sex', title: '性别', width: 70 },
  { colKey: 'collegeYear', title: '大学年级', width: 100 },
  { colKey: 'college', title: '学院', width: 180 },
  {colKey:'major',title:'专业',width:160,ellipsis:true},
  { colKey: 'className', title: '班级', width: 220 },
]
const previewColumns = [
  { colKey: 'studentNo', title: '学号' },
  { colKey: 'name', title: '姓名' },
  { colKey: 'sex', title: '性别' },
  { colKey: 'year', title: '年级' },
  { colKey: 'college', title: '学院' },
  { colKey: 'className', title: '班级' },{colKey:'major',title:'专业'},{colKey:'campus',title:'校区',width:150},
]
function changeSelection(value: Array<string | number>) {
  selected.value = value
}
async function exportRows() {
 await run(async()=>{
 const all:AdminStudent[]=[]
 for(let page=1;;page++){const result=await managementService.getStudentPage({page,pageSize:100,search:search.value,className:className.value,...(college.value==='all'?{}:{college:college.value})});all.push(...result.items);if(all.length>=result.total||!result.items.length)break}
  downloadCsv('学生名单', [
    ['学号', '姓名', '性别', '年级', '学院', '班级','专业'],
    ...all.map((item) => [
      item.studentNo,
      item.name,
      item.sex === 'male' ? '男' : '女',
      item.collegeYear,
      item.college,
      item.className,item.major||'',
    ]),
  ])
 })
}
function template() {
  downloadCsv('学生名单模板', [
    ['学号', '姓名', '性别', '年级', '学院', '班级','专业','校区'],
  ])
}
function openEdit() {
  patch.college = ''
  patch.className = '';patch.major=''
  actionError.value = ''
  edit.value = true
}
async function save() {
  if (
    await run(() =>
      adminService.updateStudents(selected.value.map(String), { ...patch }),
    )
  ) {
    edit.value = false
    selected.value = []
    await refresh()
  }
}
async function choose(event: Event) {
  await run(async () => {
    const file = await fileFromEvent(event)
    if (file) {
      parseCsv(file.csv)
      incoming.value = file.csv
      filename.value = file.name
      importDialog.value = true
    }
  })
}
async function confirmImport() {
  if (await run(() => adminService.importStudents(incoming.value))) {
    importDialog.value = false
    incoming.value = ''
    await refresh()
  }
}
onActivated(()=>{void refresh();if(schoolAccess.value)void refreshColleges()})
</script>
<template>
  <div class="page-heading">
    <div>
      <h1>学生名单</h1>
      <p class="subtitle">{{schoolAccess?'维护学生档案，导入名单并批量调整学院、班级':`仅查看${access?.college||'本院'}的学生与班级`}}</p>
    </div>
    <div v-if="schoolAccess" class="actions">
      <t-button variant="outline" @click="template">下载模板</t-button
      ><t-button theme="primary" :loading="busy" @click="fileInput?.click()"
        ><template #icon><UploadIcon /></template>导入学生名单</t-button
      ><input
        ref="fileInput"
        class="file-input"
        type="file"
        accept=".csv,.xlsx"
        @change="choose"
      />
    </div>
  </div>
  <ResourceError :error="collegeError" @retry="refreshColleges"/><ResourceError :error="error" @retry="refresh" /><t-alert
    v-if="actionError && !edit && !importDialog"
    theme="error"
    class="error-box"
    :message="actionError"
  />
  <section class="panel">
    <div class="toolbar">
      <t-input
        v-model="search"
        clearable
        placeholder="搜索学号、姓名或班级"
        @change="current = 1"
      /><t-select v-if="schoolAccess" v-model="college" @change="current = 1"
        ><t-option value="all" label="全部学院" /><t-option
          v-for="name in colleges"
          :key="name"
          :value="name"
          :label="name" /></t-select
      ><t-tag v-if="!schoolAccess" theme="primary" variant="light">{{access?.college}}</t-tag><t-button variant="outline" @click="openClasses">{{className||'选择班级'}}</t-button><t-button v-if="className" variant="text" @click="className=''">全部班级</t-button><RefreshButton variant="outline" :loading="loading" @click="refresh"
        >刷新</RefreshButton
      ><t-button v-if="schoolAccess" class="push-right" variant="outline" @click="exportRows"
        ><template #icon><DownloadIcon /></template>导出当前名单</t-button
      >
    </div>
    <div class="table-toolbar">
      <span>共 {{ data.total }} 人 · 本页 {{ list.length }} 人 · 已选择 {{ selected.length }} 人</span
      ><t-button v-if="schoolAccess"
        theme="primary"
        variant="text"
        :disabled="!selected.length"
        @click="openEdit"
        ><template #icon><EditIcon /></template>批量修改学院 / 班级</t-button
      >
    </div>
    <div class="table-wrap">
      <t-table
        row-key="id"
        :data="list"
        :columns="schoolAccess?columns:columns.filter(column=>column.colKey!=='row-select')"
        :selected-row-keys="selected"
        :loading="loading"
        hover
        :pagination="pagination"
        @select-change="changeSelection"
        @page-change="changePage"
        ><template #sex="{ row }">{{
          row.sex === 'male' ? '男' : '女'
        }}</template
        ><template #collegeYear="{ row }"
          >大{{ ['一', '二', '三', '四'][row.collegeYear - 1] }}</template
        ></t-table
      >
    </div>
  </section>
  <t-dialog
    :visible="edit"
    header="批量修改学生信息"
    :confirm-loading="busy"
    :close-on-overlay-click="false"
    @close="!busy && (edit = false)"
    @confirm="save"
    ><t-alert v-if="actionError && edit" theme="error" :message="actionError" />
    <p class="muted">
      将更新已选择的
      {{ selected.length }} 名学生。已生成成绩的测试性别、年级保留原始记录。
    </p>
    <t-form label-align="top"
      ><t-form-item label="学院"
        ><t-select v-model="patch.college" filterable placeholder="请选择学院"><t-option v-for="item in collegeDirectory" :key="item.id" :value="item.name" :label="item.name"/></t-select></t-form-item
      ><t-form-item label="专业（选填，留空不修改）"><t-input v-model="patch.major" :maxlength="100"/></t-form-item><t-form-item label="班级"
        ><t-input
          v-model="patch.className"
          :maxlength="60" /></t-form-item></t-form
  ></t-dialog>
  <t-dialog
    :visible="importDialog"
    header="核对学生名单"
    width="900px"
    :confirm-loading="busy"
    :close-on-overlay-click="false"
    confirm-btn="确认导入"
    @close="!busy && (importDialog = false)"
    @confirm="confirmImport"
    ><t-alert
      v-if="actionError && importDialog"
      theme="error"
      :message="actionError" />
    <p>{{ filename }} · {{ preview.length }} 名学生</p>
    <p class="muted">
      仅新增学生，不覆盖已有档案；学号重复或格式错误时整批不导入。大学年级填1—4。
    </p>
    <p class="muted">
      模板含「校区」列，只支持 海棠校区 / 苏稽校区；留空或旧模板没有校区列时按学院归属自动匹配，校区填错或无法归属时整批不导入。
    </p>
    <t-table
      row-key="id"
      :data="preview"
      :columns="previewColumns"
      max-height="360"
      size="small"
  /></t-dialog>

  <t-dialog placement="center" :visible="classesOpen" header="按班级查看学生" width="min(800px, 94vw)" :footer="false" @close="classesOpen=false">
    <div class="toolbar"><t-input v-model="classSearch" placeholder="搜索班级" clearable @enter="classPage=1;classes.refresh()" @clear="classPage=1;classes.refresh()"/><t-button @click="classPage=1;classes.refresh()">查询</t-button></div>
    <ResourceError :error="classes.error.value" @retry="classes.refresh"/>
    <t-table row-key="id" :data="classes.data.value.items" :loading="classes.loading.value" :columns="[{colKey:'college',title:'学院'},{colKey:'className',title:'班级'},{colKey:'students',title:'学生人数',width:100},{colKey:'action',title:'操作',width:110}]"><template #action="{row}"><t-button variant="text" @click="pickClass(row)">查看学生</t-button></template></t-table>
    <t-pagination v-model:current="classPage" :total="classes.data.value.total" :page-size="20" :show-page-size="false" @change="classes.refresh"/>
  </t-dialog>
</template>

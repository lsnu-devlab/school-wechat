export interface StatisticsQuery {itemCode?:string; year?:number; college?:string; grade?:number; sex?:string; className?:string;major?:string;campus?:string;page?:number;pageSize?:number;group?:'college'|'grade'|'sex'|'className'|'major'|'year';includeCharts?:boolean;chartPage?:number;chartPageSize?:number;chartSex?:'male'|'female';chartGradeGroup?:'lower'|'upper' }
export interface StatisticsRow { name:string; count:number; scored:number; passed:number; excellent:number; passRate:number|null; excellentRate:number|null }
export interface StatisticsChartItem {code:string;scored:number;failed:number;averageScore:number|null;failureRate:number|null;measured:number;box:[number,number,number,number,number]|null}
export interface StatisticsCharts {cohort:{year:number;sex:'male'|'female';gradeGroup:'lower'|'upper';scoringVersion:string}|null;page:number;pageSize:number;totalColleges:number;projects:string[];boxItem:string;colleges:{name:string;items:StatisticsChartItem[]}[]}
export interface StatisticsResult { groupTotal?:number;years:number[]; summary:StatisticsRow; groups:StatisticsRow[]; trend:StatisticsRow[]; weak:{name:string;count:number;failed:number;rate:number|null}[];charts?:StatisticsCharts }
export interface ProjectUsageQuery { date?:string; project?:string; page:number; pageSize:number }
export interface ProjectUsageRow { date:string; college:string; project:string; quota:number; occupied:number; remaining:number; checkedIn:number; checkInRate:number|null }
export interface ProjectUsageSummary { quota:number; occupied:number; checkedIn:number; checkInRate:number|null }
/** available=false 表示正式数据尚未接入；本地开发预览由 tests/support/web-server 注入 fixture。 */
export interface ProjectUsageResult { available:boolean; rows:ProjectUsageRow[]; total:number; page:number; pageSize:number; summary:ProjectUsageSummary; filters:{dates:string[];projects:string[]} }

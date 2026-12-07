import type { Field, Item } from '../core/types'

export const fields: Field[] = [
  {key:'driver',label:'主动轮',type:'number',min:8,max:160,unit:'齿'},
  {key:'driven',label:'从动轮',type:'number',min:8,max:160,unit:'齿'},
  {key:'belt',label:'皮带齿数',type:'number',min:20,max:450,unit:'齿'},
  {key:'pitch',label:'三件共同节距',type:'number',min:1,max:15,unit:'mm',step:0.5},
]

const drive=(driver:number,driven:number,belt:number,pitch:number):Item['values']=>({driver,driven,belt,pitch})

export const seedRecords:Item[] = [
  {id:'BT-01',name:'半速·基准轮组',group:'5 mm 节距',values:drive(24,48,100,5),note:'100 齿环带用于首轮范例。'},
  {id:'BT-02',name:'三分之二速·备用轮组',group:'5 mm 节距',values:drive(24,36,92,5),note:'备用从动轮以黄标识别。'},
  {id:'BT-03',name:'等速·透明轮组',group:'5 mm 节距',values:drive(30,30,86,5),note:'透明轮展示同直径的包绕关系。'},
  {id:'BT-04',name:'三分之一速·强减速组',group:'5 mm 节距',values:drive(18,54,92,5),note:'小轮接触弧较短。'},
  {id:'BT-05',name:'半速·小节距轮组',group:'3 mm 节距',values:drive(28,56,148,3),note:'三件均取自同一细节距盒。'},
  {id:'BT-06',name:'超载演示·反向速比组',group:'5 mm 节距',values:drive(48,24,100,5),note:'标好主动轮，展示齿数反置后的加速。'},
]

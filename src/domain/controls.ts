import type { Field, Scenario } from '../core/types'

export const controls: Field[] = [
  {key:'rpm',label:'主动轴速度',type:'number',min:20,max:3000,unit:'rpm'},
  {key:'outMin',label:'输出转速下限',type:'number',min:1,max:6000,unit:'rpm'},
  {key:'outMax',label:'输出转速上限',type:'number',min:1,max:6000,unit:'rpm'},
  {key:'centerMin',label:'滑台中心距下限',type:'number',min:10,max:1000,unit:'mm'},
  {key:'centerMax',label:'滑台中心距上限',type:'number',min:10,max:1000,unit:'mm'},
  {key:'wrap',label:'小轮最小包角',type:'number',min:30,max:180,unit:'°'},
]

export const scenarios:Scenario[] = [
  {name:'1800 rpm 桌面演示',description:'宽底板预留 130–170 mm 安装行程。',values:{rpm:1800,outMin:750,outMax:1250,centerMin:130,centerMax:170,wrap:150}},
  {name:'短底板夹装档',description:'仅能提供 84–110 mm 行程，检查现有皮带能否配用。',values:{rpm:1800,outMin:750,outMax:1250,centerMin:84,centerMax:110,wrap:150}},
  {name:'低速慢观察',description:'改用 1200 rpm，允许较宽的输出档。',values:{rpm:1200,outMin:550,outMax:1250,centerMin:120,centerMax:180,wrap:155}},
]

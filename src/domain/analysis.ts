import type { Item, Parameters, Result } from '../core/types'
import { openBelt, outline } from './geometry'

const fixed=(value:number)=>Number(value.toFixed(2))
const bounds=(x:number,lo:number,hi:number)=>x>=lo-1e-8 && x<=hi+1e-8

export function evaluate(items:Item[],parameters:Parameters):Result {
  const [rpm,outMin,outMax,centerMin,centerMax,minWrap]=['rpm','outMin','outMax','centerMin','centerMax','wrap'].map(key=>Number(parameters[key]))
  const valid=[rpm,outMin,outMax,centerMin,centerMax,minWrap].every(value=>Number.isFinite(value) && value>0) &&
    outMin<=outMax && centerMin<=centerMax && minWrap<=180
  const findings:Result['findings']=[]
  const marks:Result['plot']['marks']=[]
  let accepted=0
  let feasible=0
  let layout:Result['plot']['layout']
  let preferred:Result['plot']['layout']
  for (const item of valid?items:[]) {
    const [driver,driven,belt,pitch]=['driver','driven','belt','pitch'].map(key=>Number(item.values[key]))
    const numeric=[driver,driven,belt].every(value=>Number.isInteger(value) && value>0) && Number.isFinite(pitch) && pitch>0
    const geometry=numeric?openBelt(driver,driven,pitch,belt):undefined
    if (!geometry) {
      findings.push({id:item.id,title:item.name,detail:numeric?'皮带过短，两轮节圆相接时仍无法闭合。':'轮齿与带齿须为正整数，节距需为正。',value:'无法试配',tone:'warn'})
      continue
    }
    feasible++
    const {center,wrap}=geometry
    const output=rpm*driver/driven
    const issues=[
      !bounds(output,outMin,outMax)?'输出转速超出所需区间':'',
      !bounds(center,centerMin,centerMax)?'中心距超出滑台行程':'',
      wrap<minWrap-1e-8?'小轮包角偏小':'',
    ].filter(Boolean)
    if (!issues.length) {
      accepted++
      preferred ??= outline(geometry)
    }
    layout ??= outline(geometry)
    findings.push({id:item.id,title:item.name,
      detail:`从动/主动 ${fixed(driver/driven)} · 轴距 ${fixed(center)} mm · 小轮 ${fixed(wrap)}°${issues.length?' · '+issues.join('、'):''}`,
      value:`${fixed(output)} rpm`,tone:issues.length?'warn':'good'})
    marks.push({label:item.name,value:fixed(center),limit:centerMax,group:item.group})
  }
  return {
    headline:!items.length?'待登记轮带组合':!valid?'待核对试配边界':accepted?`${accepted} 组可装上滑台`:'当前滑台无合格轮组',
    summary:valid?`主动轴 ${rpm} rpm · 输出 ${outMin}–${outMax} rpm · 滑台 ${centerMin}–${centerMax} mm。`:'检查主动转速、上下界和包角。',
    metrics:[
      {label:'几何可闭合',value:`${feasible} / ${items.length}`,detail:'皮带长度可绕开两个不重叠的节圆'},
      {label:'滑台合格',value:`${accepted} 组`,detail:'转速、轴距与小轮包角同时满足约束'},
      {label:'小轮包角下限',value:valid?`${minWrap}°`:'—',detail:'两条外公切线之间的接触弧'},
    ],
    findings,
    plot:{title:'候选中心距与开口带轮廓',unit:'mm',variant:'bars',marks,layout:preferred??layout},
  }
}

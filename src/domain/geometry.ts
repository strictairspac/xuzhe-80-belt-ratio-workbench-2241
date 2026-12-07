import type { PlotLayout } from '../core/types'

type Point=[number,number]

export function openBelt(driver:number, driven:number, pitch:number, teeth:number) {
  const r1=driver*pitch/(2*Math.PI)
  const r2=driven*pitch/(2*Math.PI)
  const change=Math.abs(r1-r2)
  const required=pitch*teeth
  const length=(center:number)=>{
    const alpha=Math.asin(change/center)
    return Math.PI*(r1+r2)+2*(Math.sqrt(center**2-change**2)+change*alpha)
  }
  let low=r1+r2
  let high=required
  if (high<=low || length(low)>=required) return undefined
  for (let i=0;i<55;i++) {
    const middle=(low+high)/2
    if (length(middle)>required) high=middle
    else low=middle
  }
  const center=(low+high)/2
  return {center,wrap:180-360*Math.asin(change/center)/Math.PI,r1,r2}
}

function arc(x:number,y:number,radius:number,start:number,end:number):Point[] {
  return Array.from({length:25},(_,i)=>{
    const angle=start+i*(end-start)/24
    return [x+radius*Math.cos(angle),y+radius*Math.sin(angle)]
  })
}

export function outline({r1,r2,center}:NonNullable<ReturnType<typeof openBelt>>):PlotLayout {
  const vertical=12+Math.max(r1,r2)
  const first=12+r1
  const second=first+center
  const a=Math.acos((r1-r2)/center)
  const left=arc(first,vertical,r1,a,2*Math.PI-a)
  const right=arc(second,vertical,r2,-a,a)
  return {
    width:second+r2+12,height:vertical*2,
    paths:[
      {points:[...left,...right,left[0]],tone:'good'},
      {points:arc(first,vertical,r1,0,2*Math.PI),tone:'neutral'},
      {points:arc(second,vertical,r2,0,2*Math.PI),tone:'neutral'},
      {points:[[first,vertical],[second,vertical]],tone:'neutral'},
    ],
  }
}

import {schoolPeriods} from '../personal-engine.mjs';
import {mergeAdjacentCourses} from './course-import-data.mjs';

const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const norm=text=>text.replace(/\s/g,'').replace(/：/g,':').replace(/[–—－]/g,'-').replace(/～/g,'~');
function headingDay(text){
  const value=norm(text.normalize('NFKC'));
  if(/^[一二三四五六日天]$/.test(value))return '一二三四五六日'.indexOf(value.replace('天','日'));
  const match=value.match(/(?:星期|周|礼拜)([一二三四五六日天1-7-])/);
  if(!match)return -1;
  // OCR may attach a calendar date to the weekday, or read 一 as a dash.
  // Accept those header variants without treating course/week metadata as days.
  const rest=(value.slice(0,match.index)+value.slice(match.index+match[0].length)).replace(/[()]/g,'');
  if(rest&&!/^(?:(?:\d{4}[-/.年])?\d{1,2}[-/.月])?\d{1,2}日?$/.test(rest))return -1;
  return /[1-7]/.test(match[1])?Number(match[1])-1:'一二三四五六日'.indexOf(match[1].replace('天','日').replace('-','一'));
}
const timePattern=/((?:[01]?\d|2[0-3]):[0-5]\d)\s*[-~至]\s*((?:[01]?\d|2[0-3]):[0-5]\d)/;
const weeksPattern=/(\d{1,2}(?:-\d{1,2})?(?:[,、，]\d{1,2}(?:-\d{1,2})?)*)周/;
const metadataWeeks=/(?<!\d)(?:第\s*)?(\d{1,2}(?:\s*[-–—~～至]\s*\d{1,2})?(?:\s*[,、，]\s*\d{1,2}(?:\s*[-–—~～至]\s*\d{1,2})?)*)\s*周/g;
const aliases={'第一教学楼':'一教','第二教学楼':'二教','第三教学楼':'三教','第四教学楼':'四教',
  '理科教学楼':'理教','文史楼':'文史','哲学楼':'哲学','地学楼':'地学','国际关系学院':'国关',
  '政府管理学院':'政管','邱德拔体育馆':'邱德拔',...Object.fromEntries(['一教','二教','三教','四教','理教','文史','哲学','地学','国关','政管','邱德拔','五四体育场','第一体育馆','第二体育馆'].map(x=>[x,x]))};

export function readTimeRange(text){
  const value=norm(text),time=value.match(timePattern);
  if(time)return [time[1].padStart(5,'0'),time[2].padStart(5,'0')];
  const period=value.match(/^第?(\d{1,2})(?:[-~](\d{1,2}))?(?:节|节课)?$/);
  if(period){const a=Number(period[1]),b=Number(period[2]||period[1]);if(a>=1&&b>=a&&b<=12)return [schoolPeriods[a-1].start,schoolPeriods[b-1].end];}
  return null;
}
export function readLocation(text){
  const value=norm(text);
  for(const key of Object.keys(aliases).sort((a,b)=>b.length-a.length)){
    const match=value.match(new RegExp('^(?:地点|教室|上课地点)?[:：]?'+key+'([A-Za-z]?\\d[\\w-]*)?(?:教室)?$'));
    if(match)return [aliases[key],match[1]||''];
  }
  const custom=text.match(/^(?:地点|教室|上课地点)[:：](.+)/);return custom?[custom[1],'']:null;
}

// Follow changes in the row background. A solid coloured course is an area,
// not a rule at its midpoint. The upper RGB quantile ignores dark glyphs even
// on tightly packed lines, where strokes can cover over half the scanline.
function pixelBorders({data,width,height},vertical){
  return (left,right)=>{
    const limit=vertical?height:width,length=vertical?width:height;
    const a=Math.max(0,Math.ceil(left)),b=Math.min(limit,Math.floor(right)),span=b-a;
    if(span<30)return [];
    const groups=[],colors=[],histograms=[new Uint32Array(256),new Uint32Array(256),new Uint32Array(256)];
    for(let y=0;y<length;y++){
      histograms.forEach(histogram=>histogram.fill(0));
      for(let x=a;x<b;x++){
        const i=(vertical?x*width+y:y*width+x)*4;
        for(let channel=0;channel<3;channel++)histograms[channel][data[i+channel]]++;
      }
      colors.push(histograms.map(histogram=>{let count=0;for(let value=0;value<256;value++){count+=histogram[value];if(count>=span*.85)return value;}return 255;}));
    }
    // Resizing / JPEG softens a pale edge over several pixels. Compare both
    // sides of the edge rather than requiring a large one-pixel jump.
    for(let y=1;y<length;y++){
      const before=colors[Math.max(0,y-2)],after=colors[Math.min(length-1,y+2)];
      if(after.some((value,i)=>Math.abs(value-before[i])>14)){
        const last=groups.at(-1);if(last&&y-last.at(-1)<=3)last.push(y);else groups.push([y]);
      }
    }
    return groups.map(g=>g.reduce((a,b)=>a+b,0)/g.length);
  };
}
export const imageBorders=pixels=>pixelBorders(pixels,false);
export const imageColumnBorders=pixels=>pixelBorders(pixels,true);

function recoverHeadings(headings,items,lineHeight,height,verticalLines){
  // OCR often discards the isolated 一 as a horizontal rule. Reconstruct a
  // missing column only when weekday order, spacing, both vertical edges and
  // a separate time axis agree. Cropped columns must not become invented days.
  if(headings.some((h,i)=>i&&h.day<=headings[i-1].day))return headings;
  if(headings.every((h,i)=>h.day===i))return headings;
  const step=median(headings.slice(1).map((h,i)=>(h.x-headings[i].x)/(h.day-headings[i].day)));
  const origin=median(headings.map(h=>h.x-h.day*step)),tolerance=Math.max(6,lineHeight*.65);
  if(step<lineHeight*2||headings.some(h=>Math.abs(h.x-origin-h.day*step)>Math.max(tolerance,step*.1)))return headings;
  const top=Math.min(...headings.map(h=>h.top)),bottom=Math.max(...headings.map(h=>h.bottom));
  const edges=verticalLines(Math.max(0,top-lineHeight/2),Math.min(height,bottom+lineHeight*3));
  if(edges.length<2)return headings;
  const result=[...headings],axis=items.filter(item=>item.top>bottom&&readTimeRange(item.text));
  for(let day=0;day<headings.at(-1).day;day++){
    if(headings.some(h=>h.day===day))continue;
    const x=origin+day*step,left=x-step/2,right=x+step/2;
    if(left<0||!edges.some(edge=>Math.abs(edge-left)<tolerance)||!edges.some(edge=>Math.abs(edge-right)<tolerance))continue;
    if(axis.filter(item=>Math.max(...item.box.map(p=>p[0]))<left+tolerance).length<2)continue;
    result.push({day,x,y:median(headings.map(h=>h.y)),top,bottom});
  }
  return result.sort((a,b)=>a.x-b.x);
}

export function readCourseCell(texts){
  const normalized=texts.map(text=>text.trim().replace(/：/g,':'));
  const explicit=normalized.findIndex(text=>/^(课程名称|课程名)\s*:/.test(text));
  const titleLines=[];let metadataStart=explicit>=0?explicit:0;
  for(let i=metadataStart;i<normalized.length;i++){
    let part=normalized[i].replace(/^(课程名称|课程名)\s*:\s*/,'');
    const marker=part.search(/上课信息\s*:|(?:任课教师|授课教师|教师|老师|学分|课程编号|课程号)\s*:|(?:上课)?(?:地点|时间|周数)\s*:/);
    if(marker>=0){
      const prefix=part.slice(0,marker).trim();
      if(prefix&&!/^[A-Za-z]?\d[\w-]*$/.test(prefix)&&!readLocation(prefix)&&!weeksPattern.test(norm(prefix)))titleLines.push(prefix);
      metadataStart=i;break;
    }
    if(readLocation(part)||weeksPattern.test(norm(part))||timePattern.test(norm(part))){metadataStart=i;break;}
    if(part&&!/^[A-Za-z]?\d[\w-]*$/.test(part))titleLines.push(part);
    metadataStart=i+1;
    // Without field labels, the first line is a title unless the following line
    // is clearly a continuation before a known location/week field.
    if(explicit<0&&i===0&&!normalized.slice(1).some(t=>readLocation(t)||weeksPattern.test(norm(t))))break;
  }
  const title=titleLines.join(titleLines.every(t=>/[\u4e00-\u9fff]/.test(t))?'':' ').replace(/\s*[（(]主[）)]\s*$/,'').trim();
  if(!title||/推荐自习|空闲至|暂无课程|午休/.test(title))return null;
  const metadata=normalized.slice(metadataStart).join('\n'),body=norm(metadata);
  const weeks=[...metadata.matchAll(metadataWeeks)],places=[];
  // Preserve line boundaries and remove week ranges before joining a wrapped
  // building/room. Otherwise "理教203\n1-16周" becomes room "2031-16".
  const placeText=metadata.replace(metadataWeeks,' ').split('\n').map(norm).join('\n');
  // Location, room and teacher may wrap across separate OCR lines. Search only
  // metadata, so a building name inside the course title is not a location.
  const keys=Object.keys(aliases).sort((a,b)=>b.length-a.length);
  const pattern=new RegExp('('+keys.join('|')+')(?:\\s*([A-Za-z]?\\d[\\w-]*))?','g');
  for(const match of placeText.matchAll(pattern))places.push([aliases[match[1]],match[2]||'']);
  if(!places.length){const custom=normalized.slice(metadataStart).map(readLocation).find(Boolean);if(custom)places.push(custom);}
  const warnings=[];
  if(places.length>1||weeks.length>1)warnings.push('这一格可能有多门课程，请分开核对');
  return {title,place:places[0]?.[0]||'',room:places[0]?.[1]||'',weeks:norm(weeks[0]?.[1]||'').replace(/[~至]/g,'-'),
    parity:body.includes('单双周')?'all':body.includes('单周')?'odd':body.includes('双周')?'even':'all',warnings,source:texts.join('\n')};
}

export function parseTimetable(lines,width,height,horizontalLines=()=>[],verticalLines=()=>[]){
  const items=lines.map(line=>{const xs=line.box.map(p=>p[0]),ys=line.box.map(p=>p[1]);return {...line,x:xs.reduce((a,b)=>a+b)/xs.length,y:ys.reduce((a,b)=>a+b)/ys.length,top:Math.min(...ys),bottom:Math.max(...ys)};});
  if(!items.length)return [];
  const lineHeight=median(items.map(x=>x.bottom-x.top));
  const candidates=items.map(x=>({...x,day:headingDay(x.text)})).filter(x=>x.day>=0);
  const groups=candidates.map(a=>candidates.filter(b=>Math.abs(a.y-b.y)<lineHeight*1.3));
  let headings=(groups.sort((a,b)=>b.length-a.length)[0]||[]).sort((a,b)=>a.x-b.x);
  if(headings.length<3)return [];
  if(new Set(headings.map(x=>x.day)).size!==headings.length)return [];
  headings=recoverHeadings(headings,items,lineHeight,height,verticalLines);
  const step=median(headings.slice(1).map((x,i)=>x.x-headings[i].x)),leftEdge=headings[0].x-step/2,headerBottom=Math.max(...headings.map(x=>x.bottom));
  const axis=items.filter(x=>x.x<leftEdge&&x.top>headerBottom&&readTimeRange(x.text)).sort((a,b)=>a.y-b.y),rows=[];
  for(const item of axis){
    const times=readTimeRange(item.text),last=rows.at(-1);
    if(last&&Math.abs(last.y-item.y)<lineHeight*2.8&&last.times.join()===times.join())last.y=(last.y+item.y)/2;
    else rows.push({y:item.y,times});
  }
  if(!rows.length)return [];
  const axisBorders=horizontalLines(0,leftEdge);
  rows.forEach((row,i)=>{
    const before=axisBorders.filter(y=>y>headerBottom&&y<row.y),after=axisBorders.filter(y=>y>row.y);
    row.top=before.length?Math.max(...before):i?(rows[i-1].y+row.y)/2:headerBottom+lineHeight/2;
    row.bottom=after.length?Math.min(...after):i+1<rows.length?(row.y+rows[i+1].y)/2:height;
  });
  const result=[];
  headings.forEach((heading,col)=>{
    const left=col?(headings[col-1].x+heading.x)/2:leftEdge,right=col+1<headings.length?(heading.x+headings[col+1].x)/2:heading.x+step/2;
    const content=items.filter(x=>x.x>=left&&x.x<right&&x.y>rows[0].top&&x.y<rows.at(-1).bottom);
    const rowEdges=[rows[0].top,...rows.map(row=>row.bottom)];
    const detected=horizontalLines(left+step*.06,right-step*.06).filter(y=>rowEdges.some(edge=>Math.abs(edge-y)<Math.max(6,lineHeight*.65)));
    let borders=[rows[0].top,...detected.filter(y=>y>rows[0].top+4&&y<rows.at(-1).bottom-4),rows.at(-1).bottom].sort((a,b)=>a-b);
    if(detected.filter(y=>y>=rows[0].top-4&&y<=rows.at(-1).bottom+4).length<2)borders=[...rows.map(r=>r.top),rows.at(-1).bottom];
    for(let i=0;i<borders.length-1;i++){
      const top=borders[i],bottom=borders[i+1],cell=content.filter(x=>x.y>top&&x.y<bottom).sort((a,b)=>a.y-b.y||a.x-b.x);
      if(!cell.length)continue;
      const covered=rows.filter(r=>r.y>top-3&&r.y<bottom+3),times=covered.length?[covered[0].times[0],covered.at(-1).times[1]]:['',''];
      const parsed=readCourseCell(cell.map(x=>x.text.trim()));if(!parsed)continue;
      if(cell.some(x=>x.confidence<.9))parsed.warnings.push('部分文字不清晰，请对照原图');
      result.push({...parsed,weekday:heading.day,start_time:times[0],end_time:times[1],
        box:[Math.max(0,left)/width,top/height,Math.min(width,right)/width,bottom/height]});
    }
  });
  return mergeAdjacentCourses(result).slice(0,80);
}

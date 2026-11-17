// Use the same capacity rules in public queries and personal recommendations.
export function roomCapacity(room) {
  const raw=room?.cap;
  if(!['string','number'].includes(typeof raw)||String(raw).trim()==='')return null;
  const value=Number(raw);
  return Number.isSafeInteger(value)&&value>0?value:null;
}

export function capacityRange(minSeats='',maxSeats='') {
  const present=value=>value!=null&&String(value).trim()!=='';
  const min=roomCapacity({cap:minSeats}),max=roomCapacity({cap:maxSeats});
  let error='';
  if((present(minSeats)&&min===null)||(present(maxSeats)&&max===null))error='座位数请填写正整数';
  else if(min!==null&&max!==null&&min>max)error='最多座位数不能少于最少座位数';
  return {min,max,error};
}

export function matchesCapacity(room,{min,max,error}) {
  if(error)return false;
  if(min===null&&max===null)return true;
  const value=roomCapacity(room);
  return value!==null&&(min===null||value>=min)&&(max===null||value<=max);
}

export function capacityLabel({min,max,error}) {
  if(error)return '座位数待修改';
  if(min===null&&max===null)return '座位不限';
  if(min===max)return `${min} 座`;
  if(min===null)return `最多 ${max} 座`;
  if(max===null)return `至少 ${min} 座`;
  return `${min}–${max} 座`;
}

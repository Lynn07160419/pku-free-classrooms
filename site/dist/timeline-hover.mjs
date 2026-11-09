// Keep the crosshair aligned with the complete time scale, even when labels hide.
export function installTimelineHover(board) {
  const axis=board.querySelector('.ruler-axis');
  const ticks=[...axis.querySelectorAll('.ruler-tick')];
  const anchors=ticks.filter(tick=>tick.classList.contains('major'));
  const events=new AbortController();
  let pointer=null,touch=null,input=null,frame=0,activeRoom=null,activeRow=-1;

  function clear() {
    activeRoom?.classList.remove('crosshair-room');
    if(activeRow>=0)for(const tick of ticks.slice(activeRow,activeRow+2))tick.classList.remove('crosshair-time');
    for(const tick of anchors)tick.classList.remove('label-obscured');
    board.classList.remove('has-crosshair');
    board.style.removeProperty('--crosshair-top');
    board.style.removeProperty('--crosshair-height');
    activeRoom=null;activeRow=-1;
  }
  function cellAt(point) {
    if(!board.isConnected)return null;
    const chart=document.elementFromPoint(point.x,point.y)?.closest('.timeline');
    if(!chart||!board.contains(chart))return null;
    const y=point.y-axis.getBoundingClientRect().top;
    const row=ticks.findIndex((tick,i)=>i<ticks.length-1&&y>=tick.offsetTop&&y<ticks[i+1].offsetTop);
    return row<0?null:{room:chart.closest('.room'),row};
  }
  function show({room,row}) {
    const top=ticks[row].offsetTop,height=ticks[row+1].offsetTop-top;
    if(activeRoom!==room){activeRoom?.classList.remove('crosshair-room');room.classList.add('crosshair-room');activeRoom=room;}
    if(activeRow!==row){
      if(activeRow>=0)for(const tick of ticks.slice(activeRow,activeRow+2))tick.classList.remove('crosshair-time');
      for(const tick of ticks.slice(row,row+2))tick.classList.add('crosshair-time');
      activeRow=row;
    }
    // Visibility preserves label geometry, so hidden anchors can be measured too.
    const precise=ticks.slice(row,row+2).map(tick=>tick.querySelector('.ruler-label').getBoundingClientRect());
    const obscured=anchors.map(tick=>{
      const label=tick.querySelector('.ruler-label').getBoundingClientRect();
      return !tick.classList.contains('crosshair-time')&&precise.some(p=>label.top<p.bottom+4&&label.bottom>p.top-4);
    });
    anchors.forEach((tick,i)=>tick.classList.toggle('label-obscured',obscured[i]));
    board.style.setProperty('--crosshair-top',top+'px');
    board.style.setProperty('--crosshair-height',height+'px');
    board.classList.add('has-crosshair');
  }
  function update() {
    frame=0;
    const cell=input==='touch'&&activeRoom?.isConnected?{room:activeRoom,row:activeRow}:pointer&&cellAt(pointer);
    if(cell)show(cell);else clear();
  }
  function refresh(){if((pointer||activeRoom)&&!frame)frame=requestAnimationFrame(update);}
  function reset(){pointer=null;touch=null;input=null;cancelAnimationFrame(frame);frame=0;clear();}
  const point=event=>({x:event.clientX,y:event.clientY});
  const moved=event=>touch&&Math.hypot(event.clientX-touch.x,event.clientY-touch.y)>8;

  document.addEventListener('pointerdown',event=>{
    if(!board.contains(event.target)||!event.target.closest('.timeline'))reset();
  },{capture:true,signal:events.signal});
  board.addEventListener('pointerdown',event=>{
    if(event.pointerType!=='touch')return;
    reset();
    if(event.isPrimary&&cellAt(point(event))){input='touch';touch={id:event.pointerId,...point(event)};}
  },{passive:true,signal:events.signal});
  board.addEventListener('pointermove',event=>{
    if(event.pointerType==='touch'){
      if(input!=='touch'||(touch?.id===event.pointerId&&moved(event)))reset();
      return;
    }
    if(touch)return;
    input='mouse';pointer=point(event);refresh();
  },{passive:true,signal:events.signal});
  window.addEventListener('pointerup',event=>{
    if(event.pointerType!=='touch'||touch?.id!==event.pointerId)return;
    const cell=!moved(event)&&cellAt(point(event));
    touch=null;
    if(cell){input='touch';show(cell);}else reset();
  },{passive:true,signal:events.signal});
  board.addEventListener('pointerleave',event=>{if(event.pointerType!=='touch')reset();},{signal:events.signal});
  board.addEventListener('pointercancel',reset,{signal:events.signal});
  // Mouse hover tracks scrolling; a touch inspection ends when scrolling starts.
  window.addEventListener('scroll',()=>{if(input==='touch')reset();else refresh();},{capture:true,passive:true,signal:events.signal});
  window.addEventListener('resize',refresh,{passive:true,signal:events.signal});
  window.addEventListener('blur',reset,{signal:events.signal});
  return {refresh,destroy(){events.abort();reset();}};
}

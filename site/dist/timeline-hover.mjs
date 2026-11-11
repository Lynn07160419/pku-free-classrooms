// Keep the crosshair aligned with the complete time scale, even when labels hide.
export function installTimelineHover(board) {
  const axis=board.querySelector('.ruler-axis');
  const ticks=[...axis.querySelectorAll('.ruler-tick')];
  const anchors=ticks.filter(tick=>tick.classList.contains('major'));
  const compact=matchMedia('(max-width: 760px)');
  const intervalLabel=document.createElement('span');
  intervalLabel.className='crosshair-interval';
  intervalLabel.setAttribute('aria-hidden','true');
  axis.append(intervalLabel);
  const events=new AbortController();
  let pointer=null,touch=null,input=null,frame=0,activeRoom=null,activeInterval=-1;

  function clear() {
    activeRoom?.classList.remove('crosshair-room');
    if(activeInterval>=0)for(const tick of ticks.slice(activeInterval,activeInterval+2))tick.classList.remove('crosshair-time');
    for(const tick of anchors)tick.classList.remove('label-obscured');
    board.classList.remove('has-crosshair');
    board.style.removeProperty('--crosshair-left');
    board.style.removeProperty('--crosshair-width');
    activeRoom=null;activeInterval=-1;
  }
  function cellAt(point) {
    if(!board.isConnected)return null;
    const chart=document.elementFromPoint(point.x,point.y)?.closest('.timeline');
    if(!chart||!board.contains(chart))return null;
    const x=point.x-axis.getBoundingClientRect().left;
    const row=ticks.findIndex((tick,i)=>i<ticks.length-1&&x>=tick.offsetLeft&&x<ticks[i+1].offsetLeft);
    return row<0?null:{room:chart.closest('.room'),row};
  }
  function show({room,row}) {
    const left=ticks[row].offsetLeft,width=ticks[row+1].offsetLeft-left;
    if(activeRoom!==room){activeRoom?.classList.remove('crosshair-room');room.classList.add('crosshair-room');activeRoom=room;}
    if(activeInterval!==row){
      if(activeInterval>=0)for(const tick of ticks.slice(activeInterval,activeInterval+2))tick.classList.remove('crosshair-time');
      for(const tick of ticks.slice(row,row+2))tick.classList.add('crosshair-time');
      activeInterval=row;
    }
    // A single interval label keeps exact times readable even for a tiny break.
    intervalLabel.textContent=ticks.slice(row,row+2).map(tick=>tick.querySelector('.ruler-label').textContent).join('–');
    board.classList.add('has-crosshair');
    const axisBox=axis.getBoundingClientRect(),boardBox=board.getBoundingClientRect();
    const visibleLeft=Math.max(0,boardBox.left+board.querySelector('.ruler-corner').getBoundingClientRect().width-axisBox.left);
    const visibleRight=Math.min(axisBox.width,boardBox.right-axisBox.left);
    intervalLabel.style.maxWidth=Math.max(0,visibleRight-visibleLeft-8)+'px';
    const half=intervalLabel.getBoundingClientRect().width/2;
    intervalLabel.style.left=Math.max(visibleLeft+half+4,Math.min(left+width/2,visibleRight-half-4))+'px';
    // Visibility preserves label geometry, so hidden anchors can be measured too.
    const precise=compact.matches?[intervalLabel.getBoundingClientRect()]:ticks.slice(row,row+2).map(tick=>tick.querySelector('.ruler-label').getBoundingClientRect());
    const obscured=anchors.map(tick=>{
      const label=tick.querySelector('.ruler-label').getBoundingClientRect();
      return (compact.matches||!tick.classList.contains('crosshair-time'))&&precise.some(p=>label.left<p.right+4&&label.right>p.left-4);
    });
    anchors.forEach((tick,i)=>tick.classList.toggle('label-obscured',obscured[i]));
    board.style.setProperty('--crosshair-left',left+'px');
    board.style.setProperty('--crosshair-width',width+'px');
  }
  function update() {
    frame=0;
    const cell=input==='touch'&&activeRoom?.isConnected?{room:activeRoom,row:activeInterval}:pointer&&cellAt(pointer);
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
  return {refresh,reset,destroy(){events.abort();reset();intervalLabel.remove();}};
}

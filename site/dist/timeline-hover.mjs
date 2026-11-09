// Keep the crosshair aligned with the actual time cells, including short breaks.
export function installTimelineHover(board) {
  const axis=board.querySelector('.ruler-axis');
  const ticks=[...axis.querySelectorAll('.ruler-tick')];
  const events=new AbortController();
  let pointer=null,frame=0,activeRoom=null,activeRow=-1;

  function clear() {
    activeRoom?.classList.remove('crosshair-room');
    if(activeRow>=0)for(const tick of ticks.slice(activeRow,activeRow+2))tick.classList.remove('crosshair-time');
    board.classList.remove('has-crosshair');
    board.style.removeProperty('--crosshair-top');
    board.style.removeProperty('--crosshair-height');
    activeRoom=null;activeRow=-1;
  }

  function update() {
    frame=0;
    if(!pointer||!board.isConnected){clear();return;}
    const target=document.elementFromPoint(pointer.x,pointer.y);
    const chart=target?.closest('.timeline');
    if(!chart||!board.contains(chart)){clear();return;}
    const y=pointer.y-axis.getBoundingClientRect().top;
    const row=ticks.findIndex((tick,i)=>i<ticks.length-1&&y>=tick.offsetTop&&y<ticks[i+1].offsetTop);
    if(row<0){clear();return;}
    const room=chart.closest('.room');
    if(activeRoom!==room){activeRoom?.classList.remove('crosshair-room');room.classList.add('crosshair-room');activeRoom=room;}
    if(activeRow!==row){
      if(activeRow>=0)for(const tick of ticks.slice(activeRow,activeRow+2))tick.classList.remove('crosshair-time');
      for(const tick of ticks.slice(row,row+2))tick.classList.add('crosshair-time');
      activeRow=row;
    }
    board.style.setProperty('--crosshair-top',ticks[row].offsetTop+'px');
    board.style.setProperty('--crosshair-height',(ticks[row+1].offsetTop-ticks[row].offsetTop)+'px');
    board.classList.add('has-crosshair');
  }
  function refresh(){if(pointer&&!frame)frame=requestAnimationFrame(update);}
  function reset(){pointer=null;cancelAnimationFrame(frame);frame=0;clear();}
  board.addEventListener('pointermove',event=>{
    if(event.pointerType==='touch'){reset();return;}
    pointer={x:event.clientX,y:event.clientY};refresh();
  },{signal:events.signal});
  board.addEventListener('pointerdown',event=>{if(event.pointerType==='touch')reset();},{signal:events.signal});
  for(const type of ['pointerleave','pointercancel'])board.addEventListener(type,reset,{signal:events.signal});
  // Scrolling can move another cell under a stationary pointer.
  window.addEventListener('scroll',refresh,{capture:true,passive:true,signal:events.signal});
  window.addEventListener('resize',refresh,{passive:true,signal:events.signal});
  window.addEventListener('blur',reset,{signal:events.signal});
  return {refresh,destroy(){events.abort();reset();}};
}

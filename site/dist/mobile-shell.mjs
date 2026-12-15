import {compactViewport} from './view-preferences.mjs';

// Move existing links instead of maintaining a second set of mobile actions.
export function installMobileShell(header) {
  const sites=document.querySelector('.site-switcher');
  const account=header.querySelector('.header-right, #account-button');
  const theme=header.querySelector('.theme-picker');
  const feedback=header.querySelector('.feedback-entry');
  if(!sites||header.querySelector('.mobile-menu'))return;
  const menu=document.createElement('details');
  menu.className='mobile-menu';
  menu.innerHTML='<summary aria-label="更多：反馈、外观、账号与其他网站">更多</summary><div class="mobile-menu-panel"><span class="mobile-sites-title">其他网站</span></div>';
  header.append(menu);
  const panel=menu.querySelector('.mobile-menu-panel'),summary=menu.querySelector('summary');
  const timeReset=document.getElementById('back-to-now'),resultSummary=document.querySelector('.result-summary');
  const timeMarker=document.createComment('desktop time reset');
  if(timeReset)timeReset.before(timeMarker);
  const markers=[sites,account,theme,feedback].filter(Boolean).map(node=>{
    const marker=document.createComment('desktop position');node.before(marker);return {node,marker};
  });
  function close(restoreFocus=false){menu.open=false;if(restoreFocus)summary.focus({preventScroll:true});}
  function arrange(){
    close();
    if(compactViewport.matches){
      if(theme)panel.prepend(theme);
      if(feedback)panel.prepend(feedback);
      if(account)panel.prepend(account);
      panel.append(sites);
      if(timeReset&&resultSummary)resultSummary.append(timeReset);
    }else {
      for(const {node,marker} of markers)marker.after(node);
      if(timeReset)timeMarker.after(timeReset);
    }
    document.dispatchEvent(new Event('mobile-shell-change'));
  }
  compactViewport.addEventListener('change',arrange);
  document.addEventListener('click',event=>{
    if(menu.open&&!menu.contains(event.target))close();
    else if(event.target.closest('a,button')&&panel.contains(event.target)&&!theme?.contains(event.target))close();
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&menu.open&&!event.defaultPrevented){event.preventDefault();close(true);}
  });
  arrange();
}

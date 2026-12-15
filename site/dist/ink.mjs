// Line icons share one 24-unit grid and inherit foreground, including in dark mode.
const lines={
  time:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  place:'M19.5 10c0 5-7.5 11.5-7.5 11.5S4.5 15 4.5 10a7.5 7.5 0 1 1 15 0Zm-5 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  bookmark:'M7 3h10a2 2 0 0 1 2 2v16l-7-4-7 4V5q0-2 2-2Z',
  search:'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 5.5 5.5',
  share:'M8 8h8q2 0 2 2v10q0 2-2 2H7q-2 0-2-2V10q0-2 3-2ZM9 8V5q0-2 2-2h8q2 0 2 2v11',
  list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  timeline:'M4 4v16m5-14h11M9 12h6M9 18h9',
  account:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4.5 21a7.5 6.5 0 0 1 15 0',
  help:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM9 9a3 3 0 1 1 4.4 2.7Q12 12.3 12 14m0 3v.1',
  more:'M4 5h5v5H4zM15 5h5v5h-5zM4 15h5v5H4zM15 15h5v5h-5z',
  message:'M8 18H5a2 2 0 0 1-2-2V6q0-2 2-2h14q2 0 2 2v10q0 2-2 2h-6l-5 4Zm0-9h8m-8 4h5',
  arrow:'M5 12h14m-5-5 5 5-5 5',
  close:'m6 6 12 12M18 6 6 18',
  near:'M3 11 21 3l-8 18-2-8Z',
  table:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 9h18M3 14h18M10 9v11',
};
export const icon = name => `<svg class="ink ink-${name}" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${lines[name]}"/></svg>`;
export function decorate(root=document){
  for(const el of root.querySelectorAll('[data-ink]')){
    if(!el.querySelector('.ink'))el.insertAdjacentHTML('afterbegin',icon(el.dataset.ink));
  }
}

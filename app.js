'use strict';
const themes={grid:['藍科技','#075AAA','#50D6EE'],stars:['紫極光','#6531A6','#D0ABFF'],road:['粉泡泡','#A02060','#FFACD0'],aurora:['綠自然','#006846','#78EDBF'],geometry:['黑宇宙','#303947','#D3DAE5'],stellar:['灰星辰','#47586B','#BCCBDC']};
const defaults={theme:'geometry',mode:'dark',bg:'static',font:'100'};
const allowed={theme:Object.keys(themes),mode:['light','dark'],bg:['dynamic','static'],font:['100','125','150','175','200']};
const state={...defaults}; const root=document.documentElement;
for(const k of Object.keys(defaults)){try{const v=localStorage.getItem('driveguard.public.'+k);if(allowed[k].includes(v))state[k]=v}catch{}}
const $=id=>document.getElementById(id);
function save(k){try{localStorage.setItem('driveguard.public.'+k,state[k])}catch{}}
function render(){
 root.dataset.theme=state.theme;root.dataset.mode=state.mode;root.dataset.bg=state.bg;
 root.style.setProperty('--base',themes[state.theme][1]);root.style.setProperty('--accent',themes[state.theme][2]);root.style.setProperty('--scale',String(Number(state.font)/100));$('theme-name').textContent=themes[state.theme][0];$('font').value=state.font;
 const lite=state.mode==='light',dynamic=state.bg==='dynamic';
 $('mode-path').setAttribute('d',lite?'M12 4v2m0 12v2M4 12h2m12 0h2M6.4 6.4l1.4 1.4m8.4 8.4 1.4 1.4m0-11.2-1.4 1.4m-8.4 8.4-1.4 1.4 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z':'M20.9 13.3a9 9 0 0 1-10.2-10.2A9 9 0 1 0 20.9 13.3Z');
 $('mode').setAttribute('aria-label',lite?'亮色模式':'暗色模式');$('mode').title=lite?'目前亮色，點擊切換暗色':'目前暗色，點擊切換亮色';
 $('bg-path').setAttribute('d',dynamic?'M8 5v14l12-7Z':'M8 5v14M16 5v14');
 $('bg').setAttribute('aria-label',dynamic?'動態背景':'靜態背景');$('bg').title=dynamic?'目前動態，點擊切換靜態':'目前靜態，點擊切換動態';
 for(const b of $('theme-menu').children){const current=b.dataset.theme===state.theme;b.setAttribute('aria-pressed',String(current));b.lastChild.textContent=current?'✓':''}
}
function toggleMenu(open){$('theme-menu').hidden=!open;$('theme').setAttribute('aria-expanded',String(open));$('theme-arrow').textContent=open?'⌃':'⌄'}
for(const [key,[name]] of Object.entries(themes)){const b=document.createElement('button');b.type='button';b.dataset.theme=key;b.append(document.createTextNode(name),document.createElement('span'));b.addEventListener('click',()=>{state.theme=key;save('theme');render();toggleMenu(false);$('theme').focus()});$('theme-menu').append(b)}
$('theme').addEventListener('click',()=>toggleMenu($('theme-menu').hidden));
document.addEventListener('click',e=>{if(!e.target.closest('.theme-control'))toggleMenu(false)});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('theme-menu').hidden){toggleMenu(false);$('theme').focus()}});
$('mode').addEventListener('click',()=>{state.mode=state.mode==='light'?'dark':'light';save('mode');render()});
$('bg').addEventListener('click',()=>{state.bg=state.bg==='dynamic'?'static':'dynamic';save('bg');render()});
$('font').addEventListener('change',()=>{if(allowed.font.includes($('font').value)){state.font=$('font').value;save('font');render()}});
render();
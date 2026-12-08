// Original MiniMate face geometry, based on the approved interactive study.
// Speech is a state-driven animation, not phoneme or amplitude lip sync.
export function createFace(element) {
 const canvas=element.querySelector('canvas');
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let pointer={x:0,y:0},current=null,state='IDLE',frame=0,last=0,disposed=false;
function pose(key,t,main=true){const a=1,p={x:0,y:0,rot:0,lw:29,rw:29,lh:34,rh:34,ly:0,ry:0,arc:0,mouth:0,alpha:1};
if(key==='IDLE'){p.lh=p.rh=30;p.x=main?pointer.x*18:Math.sin(t*.5)*3;p.y=main?pointer.y*12:0;}
if(key==='LISTENING'){p.lw=p.rw=29;p.lh=p.rh=43;p.rot=.09;p.y=-3;p.ry=-2;p.x=3;}
if(key==='THINKING'){p.x=-11;p.y=-7;p.rot=-.06;p.lh=15;p.rh=27;p.ly=Math.sin(t*3)*6*a;p.ry=-Math.sin(t*3)*6*a;}
if(key==='SPEAKING'){p.lh=p.rh=29;p.y=Math.sin(t*2.7)*2*a;p.rot=Math.sin(t*2)*.025*a;p.mouth=reduced.matches?8:4+(Math.sin(t*10)+1)*5+(Math.sin(t*17)+1)*2;}
if(key==='HAPPY'){p.arc=1;p.lh=p.rh=25;p.y=-Math.abs(Math.sin(t*3))*6*a;p.rot=Math.sin(t*3)*.045*a;}
if(key==='CURIOUS'){p.lh=39;p.rh=13;p.lw=31;p.rw=26;p.rot=-.18;p.ry=6;p.y=-2;p.x=6;}
if(key==='SLEEP'){p.lh=p.rh=4;p.lw=p.rw=31;p.y=8+Math.sin(t)*2*a;}
if(key==='OFFLINE'){p.lh=p.rh=10;p.lw=p.rw=25;p.y=12;p.rot=.04;p.alpha=.32;}
if(!reduced.matches&&['IDLE','LISTENING','SPEAKING'].includes(key)){const cycle=t%5.1;const blink=cycle>4.7?Math.max(.1,1-Math.sin((cycle-4.7)/.4*Math.PI)):1;p.lh*=blink;p.rh*=blink;}
return p;}
function draw(canvas,p){const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;ctx.clearRect(0,0,w,h);ctx.save();ctx.translate(w/2,h/2);ctx.scale(w/240,w/240);ctx.translate(p.x,p.y-4);ctx.rotate(p.rot);ctx.globalAlpha=p.alpha;ctx.fillStyle='#fafafa';ctx.strokeStyle='#fafafa';ctx.lineCap='round';
function eye(x,y,width,height){ctx.save();ctx.translate(x,y);if(p.arc>.01){ctx.globalAlpha=p.alpha*p.arc;ctx.lineWidth=7;ctx.beginPath();ctx.moveTo(-width/2,4);ctx.quadraticCurveTo(0,-18,width/2,4);ctx.stroke();}if(p.arc<.99){ctx.globalAlpha=p.alpha*(1-p.arc);ctx.beginPath();ctx.roundRect(-width/2,-height/2,width,height,Math.min(width,height)/2);ctx.fill();}ctx.restore();}
eye(-29,p.ly,p.lw,p.lh);eye(29,p.ry,p.rw,p.rh);if(p.mouth>.2){ctx.globalAlpha=p.alpha*Math.min(1,p.mouth/4);ctx.beginPath();ctx.roundRect(-10,29,20,p.mouth,Math.min(6,p.mouth/2));ctx.fill();}ctx.restore();}

 function render(time=0){
   const target=pose(state,reduced.matches?0:time/1000);
   if(!current||reduced.matches)current=target;
   else {const mix=1-Math.exp(-Math.min(64,time-last)/95);for(const k of Object.keys(target))current[k]+=(target[k]-current[k])*mix;}
   last=time;draw(canvas,current);
 }
 function tick(time){if(disposed||document.hidden)return;render(time);frame=requestAnimationFrame(tick);}
 function restart(){cancelAnimationFrame(frame);if(disposed||document.hidden)return;last=performance.now();render(last);if(!reduced.matches)frame=requestAnimationFrame(tick);}
 function resize(){const r=element.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);canvas.width=Math.max(1,Math.round(r.width*dpr));canvas.height=Math.max(1,Math.round(r.height*dpr));render(performance.now());}
 const sizing=new ResizeObserver(resize);sizing.observe(element);
 const move=e=>{if(reduced.matches)return;const r=element.getBoundingClientRect();pointer={x:(e.clientX-r.left)/r.width-.5,y:(e.clientY-r.top)/r.height-.5};};
 const leave=()=>{pointer={x:0,y:0};};
 element.addEventListener('pointermove',move);element.addEventListener('pointerleave',leave);
 reduced.addEventListener('change',restart);document.addEventListener('visibilitychange',restart);restart();
 return {setState(value){state=value;restart();},destroy(){disposed=true;cancelAnimationFrame(frame);sizing.disconnect();reduced.removeEventListener('change',restart);document.removeEventListener('visibilitychange',restart);element.removeEventListener('pointermove',move);element.removeEventListener('pointerleave',leave);}};
}

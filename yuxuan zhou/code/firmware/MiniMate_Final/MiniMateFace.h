#pragma once

// Original MiniMate web face, adapted to RGB565. No external artwork/assets.
// Keep the 256x144 transfer and 10 Hz schedule to preserve SPI/audio load.
namespace MiniMateFace {
struct Pose {
  float x=0,y=0,rot=0,lw=29,rw=29,lh=34,rh=34,ly=0,ry=0,arc=0,mouth=0,alpha=1;
};
inline Pose target(FaceState state,float t) {
  Pose p;
  switch(state) {
    case IDLE: p.lh=p.rh=30;p.x=3*sinf(t*.5f);break;
    case LISTENING: p.lh=p.rh=43;p.rot=.09f;p.y=-3;p.ry=-2;p.x=3;break;
    case THINKING: p.x=-11;p.y=-7;p.rot=-.06f;p.lh=15;p.rh=27;p.ly=6*sinf(t*3);p.ry=-p.ly;break;
    case SPEAKING: p.lh=p.rh=29;p.y=2*sinf(t*2.7f);p.rot=.025f*sinf(t*2);p.mouth=4+(sinf(t*10)+1)*5+(sinf(t*17)+1)*2;break;
    case HAPPY: p.arc=1;p.lh=p.rh=25;p.y=-6*fabsf(sinf(t*3));p.rot=.045f*sinf(t*3);break;
    case CURIOUS: p.lh=39;p.rh=13;p.lw=31;p.rw=26;p.rot=-.18f;p.ry=6;p.y=-2;p.x=6;break;
    case SLEEPING: p.lh=p.rh=4;p.lw=p.rw=31;p.y=8+sinf(t)*2;break;
    case OFFLINE: p.lh=p.rh=10;p.lw=p.rw=25;p.y=12;p.rot=.04f;p.alpha=.32f;break;
  }
  if(state==IDLE || state==LISTENING || state==SPEAKING) {
    float cycle=fmodf(t,5.1f);
    float blink=cycle>4.7f?fmaxf(.1f,1-sinf((cycle-4.7f)/.4f*PI)):1;
    p.lh*=blink;p.rh*=blink;
  }
  return p;
}
inline float coverage(float distance) {return fminf(1,fmaxf(0,.5f-distance));}
inline float rounded(float x,float y,float w,float h,float radius) {
  float qx=fabsf(x)-w*.5f+radius,qy=fabsf(y)-h*.5f+radius;
  float ax=fmaxf(qx,0),ay=fmaxf(qy,0);
  return coverage(sqrtf(ax*ax+ay*ay)+fminf(fmaxf(qx,qy),0)-radius);
}
inline float eye(float x,float y,float w,float h,float arc) {
  if(fabsf(x)>w*.5f+5 || fabsf(y)>h*.5f+20)return 0;
  float normal=rounded(x,y,w,h,fminf(w,h)*.5f)*(1-arc);
  if(arc<.001f)return normal;
  // Quadratic web smile: (-w/2,4), control (0,-18), (w/2,4).
  // Distance to 12 short segments also supplies round stroke end caps.
  float best=10000,px=-w*.5f,py=4;
  for(int i=1;i<=12;i++) {
    float u=float(i)/12,nx=(u-.5f)*w,ny=4-44*u*(1-u);
    float dx=nx-px,dy=ny-py;
    float k=fminf(1,fmaxf(0,((x-px)*dx+(y-py)*dy)/(dx*dx+dy*dy)));
    float ex=x-px-k*dx,ey=y-py-k*dy;
    best=fminf(best,ex*ex+ey*ey);px=nx;py=ny;
  }
  return fmaxf(normal,coverage(sqrtf(best)-3.5f)*arc);
}
inline void draw(GFXcanvas16& canvas,FaceState state,uint32_t now,float brightness) {
  static Pose current;static bool ready=false;static uint32_t previous=0;
  Pose next=target(state,now/1000.0f);
  float mix=1-expf(-fminf(float(uint32_t(now-previous)),200)/95);
  if(!ready){current=next;ready=true;}
  else {
#define BLEND(field) current.field+=(next.field-current.field)*mix
    BLEND(x);BLEND(y);BLEND(rot);BLEND(lw);BLEND(rw);BLEND(lh);BLEND(rh);
    BLEND(ly);BLEND(ry);BLEND(arc);BLEND(mouth);BLEND(alpha);
#undef BLEND
  }
  previous=now;
  const Pose& p=current;
  float c=cosf(p.rot),s=sinf(p.rot),scale=240.0f/canvas.width();
  uint16_t* pixels=canvas.getBuffer();
  for(int y=0;y<canvas.height();y++) {
    for(int x=0;x<canvas.width();x++) {
      float dx=(x+.5f-canvas.width()*.5f)*scale-p.x;
      float dy=(y+.5f-canvas.height()*.5f)*scale-p.y+4;
      float ux=c*dx+s*dy,uy=-s*dx+c*dy;
      float v=fmaxf(eye(ux+29,uy-p.ly,p.lw,p.lh,p.arc),eye(ux-29,uy-p.ry,p.rw,p.rh,p.arc));
      if(p.mouth>.2f && fabsf(ux)<11 && uy>28 && uy<30+p.mouth)
        v=fmaxf(v,rounded(ux,uy-29-p.mouth*.5f,20,p.mouth,fminf(6,p.mouth*.5f))*fminf(1,p.mouth/4));
      uint8_t gray=uint8_t(250*v*p.alpha*brightness);
      pixels[y*canvas.width()+x]=((gray>>3)<<11)|((gray>>2)<<5)|(gray>>3);
    }
  }
}
}
inline void drawMiniMateFace(GFXcanvas16& canvas,FaceState state,uint32_t now,float brightness) {
  MiniMateFace::draw(canvas,state,now,brightness);
}

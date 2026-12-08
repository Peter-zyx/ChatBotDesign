#pragma once
#include <Arduino.h>
#include <esp_timer.h>

// One completed board-clock second per report. Audio never leaves this accumulator.
class EnvironmentTelemetry {
public:
  struct Bucket {
    uint32_t seq;
    unsigned windows, varied, active, right, light, peak;
    float rms, filtered, brightness;
    int adc, state;
    bool enabled, dark, rest, playing, manual;
    // Packed (offset_ms, event code, value). More than one transition may share a timestamp.
    unsigned eventCount, lostEvents;
    uint32_t events[160];
  };
private:
  static constexpr unsigned history=12;
  Bucket buckets[history]{};
  portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
  int previous[6]={-1,-1,-1,-1,-1,-1};
  char boot[17]{};
  Bucket& bucket(uint32_t ms) {
    const uint32_t seq=ms/1000;
    Bucket& b=buckets[seq%history];
    if(b.seq!=seq){b={};b.seq=seq;}
    return b;
  }
  void edge(Bucket& b,uint32_t ms,unsigned code,int value){
    if(previous[code]==value)return;
    previous[code]=value;
    if(b.eventCount<160)b.events[b.eventCount++]=(ms%1000)*256+code*16+value;
    else ++b.lostEvents;
  }
public:
  uint64_t bootId() const { return strtoull(boot,nullptr,16); }
  bool snapshot(uint32_t seq,Bucket& result){
    portENTER_CRITICAL(&mux);
    result=buckets[seq%history];
    portEXIT_CRITICAL(&mux);
    return result.seq==seq && (result.light || result.windows);
  }
  void begin(){snprintf(boot,sizeof boot,"%08lx%08lx",(unsigned long)esp_random(),(unsigned long)esp_random());}
  void audio(const int16_t* x,int p2p,int slot){
    int32_t sum=0;int64_t squares=0;
    for(unsigned i=0;i<128;++i){int v=x[i];sum+=v;squares+=int64_t(v)*v;}
    const float mean=sum/128.0f;
    const float rms=sqrtf(fmaxf(0,float(squares/128.0)-mean*mean));
    portENTER_CRITICAL(&mux);
    uint32_t ms=esp_timer_get_time()/1000;
    Bucket& b=bucket(ms);
    ++b.windows;b.varied+=(p2p>0);b.active+=(p2p>700);b.right+=slot;
    if(unsigned(p2p)>b.peak)b.peak=p2p;
    if(rms>b.rms)b.rms=rms;
    edge(b,ms,0,p2p>700);
    portEXIT_CRITICAL(&mux);
  }
  void screen(int adc,float filtered,float brightness,bool enabled,bool dark,bool rest,int state,bool playing,bool manual){
    portENTER_CRITICAL(&mux);
    uint32_t ms=esp_timer_get_time()/1000;
    Bucket& b=bucket(ms);
    ++b.light;b.adc=adc;b.filtered=filtered;b.brightness=brightness;b.enabled=enabled;
    b.dark=dark;b.rest=rest;b.state=state;b.playing=playing;b.manual=manual;
    edge(b,ms,1,dark);edge(b,ms,2,rest);edge(b,ms,3,state);edge(b,ms,4,playing);edge(b,ms,5,manual);
    portEXIT_CRITICAL(&mux);
  }
  // Up to ten completed seconds survive jitter. Old data beyond that horizon stays missing.
  uint32_t append(String& json,uint32_t acknowledged){
    const uint32_t now=esp_timer_get_time()/1000;
    const uint32_t current=now/1000;
    if(current==0)return acknowledged;
    uint32_t first=current>10?current-10:0;
    if(acknowledged!=UINT32_MAX && acknowledged>=first)first=acknowledged+1;
    uint32_t last=acknowledged;
    bool opened=false;
    for(uint32_t seq=first;seq<current;++seq){
      Bucket b;
      portENTER_CRITICAL(&mux);
      b=buckets[seq%history];
      portEXIT_CRITICAL(&mux);
      if(b.seq!=seq || (!b.light && !b.windows))continue;
      if(!opened){json+=",\"envBatch\":[";opened=true;}
      else json+=',';
      writeBucket(json,b,now);
      last=seq;
      // Bound both HTTP body size and time spent serializing on the network task.
      if(json.length()>7500)break;
    }
    if(opened)json+=']';
    return last;
  }
private:
  void writeBucket(String& json,const Bucket& b,uint32_t now){
    const uint32_t seq=b.seq;
    char row[440];
    snprintf(row,sizeof row,"{\"v\":1,\"boot\":\"%s\",\"now\":%lu,\"seq\":%lu,\"light\":%u,\"adc\":%d,\"filtered\":%.2f,\"bright\":%.2f,\"enabled\":%d,\"dark\":%d,\"rest\":%d,\"state\":%d,\"playing\":%d,\"manual\":%d,\"windows\":%u,\"varied\":%u,\"active\":%u,\"right\":%u,\"peak\":%u,\"rms\":%.2f,\"lost\":%u,\"edges\":[",
      boot,(unsigned long)now,(unsigned long)seq,b.light,b.adc,b.filtered,b.brightness,b.enabled,b.dark,b.rest,b.state,b.playing,b.manual,b.windows,b.varied,b.active,b.right,b.peak,b.rms,b.lostEvents);
    json+=row;
    for(unsigned i=0;i<b.eventCount;++i){if(i)json+=',';json+=String(b.events[i]);}
    json+="]}";
  }
};

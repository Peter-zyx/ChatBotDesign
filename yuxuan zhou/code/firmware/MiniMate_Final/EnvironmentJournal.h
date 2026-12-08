#pragma once
#include "EnvironmentTelemetry.h"
#include <esp_partition.h>
#include <esp_rom_crc.h>
#include <Preferences.h>
#include <sys/time.h>

// Dedicated append-only 4 KiB sectors. Never reuse an unacknowledged sector.
// Each second has its own CRC. A reboot leaves the previous open sector available to upload.
class EnvironmentJournal {
  static constexpr uint32_t sectorSize=4096, magic=0x314a4d4d;
  struct __attribute__((packed)) Header {
    uint32_t magic, ack;
    uint64_t boot, origin, runStart;
    uint32_t firstSeq, crc;
  };
  struct __attribute__((packed)) Row {
    uint16_t size;
    uint8_t flags,state;
    uint32_t seq;
    uint16_t windows,varied,active,right,light,peak,adc,lost;
    float rms,filtered,brightness;
    uint16_t events;
  };
  static_assert(sizeof(Header)==40 && sizeof(Row)==38,"Journal wire format");
  enum State:uint8_t { Available, Pending, Quarantined };
  const esp_partition_t* part=nullptr;
  SemaphoreHandle_t lock=nullptr;
  EnvironmentTelemetry* telemetry=nullptr;
  uint8_t* sectors=nullptr;
  unsigned count=0,next=0,readFrom=0,offset=0;
  int active=-1;
  bool started=false;
  uint64_t boot=0,origin=0,runStart=0,runEnd=0;
  uint32_t cursor=0,written=0,errors=0,pending=0,firstSeq=0,reserved=0;
  static uint32_t crc(const void* p,size_t n){return esp_rom_crc32_le(0,(const uint8_t*)p,n);}
  static uint32_t ticks(){return esp_timer_get_time()/1000;}
  bool erasedSector(unsigned i) const {
    uint32_t words[128];
    for(unsigned pos=0;pos<sectorSize;pos+=sizeof words){
      if(esp_partition_read(part,i*sectorSize+pos,words,sizeof words)!=ESP_OK)return false;
      for(auto value:words)if(value!=UINT32_MAX)return false;
    }
    return true;
  }
  void closeSector(){active=-1;offset=0;}
  bool allocate(uint32_t seq){
    for(unsigned k=0;k<count;k++){
      unsigned i=(next+k)%count;
      if(sectors[i]!=Available)continue;
      Header h{magic,UINT32_MAX,boot,origin,runStart,seq,0};
      h.crc=crc((uint8_t*)&h+8,28);
      if(esp_partition_erase_range(part,i*sectorSize,sectorSize)!=ESP_OK ||
         esp_partition_write(part,i*sectorSize,&h,sizeof h)!=ESP_OK){
        sectors[i]=Quarantined; ++errors;continue;
      }
      sectors[i]=Pending;++pending;active=i;firstSeq=seq;offset=sizeof h;next=(i+1)%count;return true;
    }
    return false;
  }
  bool append(const EnvironmentTelemetry::Bucket& b){
    uint8_t buf[sizeof(Row)+480+4];
    size_t bytes=sizeof(Row)+3*b.eventCount+4;
    unsigned flags=b.enabled|(b.dark<<1)|(b.rest<<2)|(b.playing<<3)|(b.manual<<4);
    Row r{(uint16_t)bytes,(uint8_t)flags,(uint8_t)b.state,b.seq,(uint16_t)b.windows,(uint16_t)b.varied,
      (uint16_t)b.active,(uint16_t)b.right,(uint16_t)b.light,(uint16_t)b.peak,(uint16_t)b.adc,
      (uint16_t)b.lostEvents,b.rms,b.filtered,b.brightness,(uint16_t)b.eventCount};
    memcpy(buf,&r,sizeof r);
    for(unsigned i=0;i<b.eventCount;i++)memcpy(buf+sizeof r+i*3,&b.events[i],3);
    uint32_t checksum=crc(buf,bytes-4);memcpy(buf+bytes-4,&checksum,4);
    if(active>=0 && (offset+bytes>sectorSize || b.seq-firstSeq>=90))closeSector();
    if(active<0 && !allocate(b.seq))return false;
    if(esp_partition_write(part,active*sectorSize+offset,buf,bytes)!=ESP_OK){closeSector();return false;}
    offset+=bytes;++written;return true;
  }
  static void writer(void* self){for(;;){((EnvironmentJournal*)self)->tick();vTaskDelay(pdMS_TO_TICKS(150));}}
  void tick(){
    xSemaphoreTake(lock,portMAX_DELAY);
    if(runEnd && !origin){
      timeval tv{};gettimeofday(&tv,nullptr);
      uint64_t utc=uint64_t(tv.tv_sec)*1000+tv.tv_usec/1000;
      if(utc>=runStart && utc<runEnd)origin=utc-ticks();
    }
    uint32_t current=ticks()/1000;
    if(runStart && origin){
      while(cursor<current){
        uint64_t at=origin+uint64_t(cursor)*1000;
        if(at>=runEnd){closeSector();cursor=current;break;}
        EnvironmentTelemetry::Bucket b;
        if(at>=runStart && telemetry->snapshot(cursor,b) && !append(b)){++errors;break;}
        ++cursor;
      }
    }
    // A device with no time source can recover only the seconds still in its RAM window.
    if(current>10 && cursor<current-10)cursor=current-10;
    xSemaphoreGive(lock);
  }
public:
  bool begin(EnvironmentTelemetry& source){
    part=esp_partition_find_first(ESP_PARTITION_TYPE_DATA,(esp_partition_subtype_t)0x40,"mmjournal");
    if(!part || part->address!=0x400000 || part->size!=0xc00000)return false;
    count=part->size/sectorSize;sectors=(uint8_t*)calloc(count,1);lock=xSemaphoreCreateMutex();
    if(!lock || !sectors)return false;
    telemetry=&source;boot=source.bootId();
    for(unsigned i=0;i<count;i++){
      Header h{};
      if(esp_partition_read(part,i*sectorSize,&h,sizeof h)!=ESP_OK)sectors[i]=Quarantined;
      else if(h.magic==magic && h.crc==crc((uint8_t*)&h+8,28)){
        if(h.ack!=0){sectors[i]=Pending;++pending;}next=(i+1)%count;
      }else if(h.magic!=UINT32_MAX || !erasedSector(i))sectors[i]=Quarantined;
      if(sectors[i]==Quarantined)++reserved;
      if(i%64==0)vTaskDelay(1);
    }
    Preferences p;if(p.begin("mm-journal",true)){
      uint64_t limits[2]{};if(p.getBytes("limits",limits,sizeof limits)==sizeof limits){runStart=limits[0];runEnd=limits[1];}p.end();
    }
    started=xTaskCreatePinnedToCore(writer,"env-store",6144,this,1,nullptr,1)==pdPASS;
    return started;
  }
  bool ready()const{return started;}
  void configure(uint64_t start,uint64_t end,uint64_t utc,uint32_t requestMs){
    xSemaphoreTake(lock,portMAX_DELAY);
    if(!origin)origin=utc-requestMs;
    if(start && (start!=runStart || end!=runEnd)){
      closeSector();runStart=start;runEnd=end;
      Preferences p;if(p.begin("mm-journal",false)){uint64_t limits[]={start,end};p.putBytes("limits",limits,sizeof limits);p.end();}
    }
    xSemaphoreGive(lock);
  }
  void status(String& payload){
    xSemaphoreTake(lock,portMAX_DELAY);
    char info[192];snprintf(info,sizeof info,",\"store\":{\"written\":%lu,\"pending\":%lu,\"errors\":%lu,\"reserved\":%lu,\"boot\":\"%016llx\"}",(unsigned long)written,(unsigned long)pending,(unsigned long)errors,(unsigned long)reserved,(unsigned long long)boot);
    xSemaphoreGive(lock);payload+=info;
  }
  void seal(){xSemaphoreTake(lock,portMAX_DELAY);closeSector();xSemaphoreGive(lock);}
  int copySector(uint8_t* dst){
    xSemaphoreTake(lock,portMAX_DELAY);int result=-1;
    for(unsigned k=0;pending && k<count;k++){
      unsigned i=(readFrom+k)%count;
      if(sectors[i]!=Pending || int(i)==active)continue;
      if(esp_partition_read(part,i*sectorSize,dst,sectorSize)==ESP_OK){
        memset(dst+4,0xff,4); // Canonical bytes even if power failed during the acknowledgement write.
        result=i;
      }
      else ++errors;
      break;
    }
    xSemaphoreGive(lock);return result;
  }
  void acknowledge(unsigned i){
    xSemaphoreTake(lock,portMAX_DELAY);
    uint32_t ack=0;
    if(sectors[i]==Pending && int(i)!=active && esp_partition_write(part,i*sectorSize+4,&ack,4)==ESP_OK){
      sectors[i]=Available;--pending;readFrom=(i+1)%count;
    }else ++errors;
    xSemaphoreGive(lock);
  }
};

#include <Arduino.h>
#include "EnvironmentTelemetry.h"
#include "EnvironmentJournal.h"
EnvironmentTelemetry environment;
EnvironmentJournal journal;
#define MINIMP3_IMPLEMENTATION
#define MINIMP3_ONLY_MP3
#define MINIMP3_NO_SIMD
#include "minimp3.h"
#include <WiFi.h>
#include <driver/i2s_std.h>
#include <driver/gpio.h>
#include <esp_rom_crc.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <atomic>
#include <mbedtls/base64.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <initializer_list>
#include <math.h>
#if !ARDUINO_USB_CDC_ON_BOOT || !ARDUINO_USB_MODE
#error "Enable USB CDC On Boot; select Hardware CDC and JTAG"
#endif
// MiniMate Final v1: Wi-Fi expression control + ILI9341 + MAX98357A test tones.
// Authenticated Wi-Fi PCM speech uses PSRAM buffering and actual playback acknowledgements.
// Original geometry/animation; Adafruit GFX supplies drawing primitives.
constexpr int PIN_CS=10, PIN_MOSI=11, PIN_CLK=12;
constexpr int PIN_DC=13, PIN_RST=21, PIN_MISO=18;
constexpr uint32_t SPI_HZ=8000000; // If wiring artifacts occur, test 1000000.
constexpr int CW=256, CH=144, OX=32, OY=48;
GFXcanvas16 face(CW,CH);
const uint16_t BLACK=0x0000;
enum FaceState { IDLE, CURIOUS, LISTENING, THINKING, SPEAKING, HAPPY, SLEEPING, OFFLINE };
const char* stateNames[]={"IDLE","CURIOUS","LISTENING","THINKING","SPEAKING","HAPPY","SLEEP","OFFLINE"};
FaceState state=IDLE;
bool demo=false;
uint32_t stateSince=0, lastFrame=0;

// Only the audio task accesses I2S buffers; only loop() accesses SPI/display.
constexpr uint32_t AUDIO_RATE=24000;
constexpr size_t AUDIO_FRAMES=256;
i2s_chan_handle_t speaker=nullptr;
uint32_t lastAudioWrite=0,maxAudioGap=0,maxAudioWrite=0;
int16_t audioSamples[AUDIO_FRAMES*2];
QueueHandle_t toneQueue=nullptr,diagnosticQueue=nullptr;
// A: radio off/static screen; B: radio on/static screen; C: radio on/animation.
std::atomic<int> diagnosticMode{0};
std::atomic<bool> screenFrozen{false},radioPaused{false};
// Speech buffers contain precomputed interleaved stereo, including silence and ramps.
struct SpeechJob {uint32_t id;int16_t* samples;size_t frames;};
QueueHandle_t speechQueue=nullptr,downloadRequests=nullptr,downloadResults=nullptr;
std::atomic<uint32_t> wantedSpeechId{0},reportedSpeechId{0};
std::atomic<int> speechStatus{0};
const char* speechStates[]={"idle","downloading","queued","playing","done","error","cancelled"};
std::atomic<uint32_t> lastNetworkSuccess{0};
std::atomic<bool> audioReady{false},audioPlaying{false},audioStop{false};
std::atomic<int> manualFace{-1};
std::atomic<int> greetingOutcome{0}; // -1 follows Wi-Fi; explicit FACE command overrides until AUTO.

bool writeAudio(size_t frames) {
  const uint8_t* data=reinterpret_cast<const uint8_t*>(audioSamples);
  size_t total=frames*2*sizeof(int16_t),sent=0;
  while(sent<total) {
    uint32_t started=micros();
    if(lastAudioWrite)maxAudioGap=max(maxAudioGap,(uint32_t)(started-lastAudioWrite));
    size_t n=0;esp_err_t err=i2s_channel_write(speaker,data+sent,total-sent,&n,1000);
    lastAudioWrite=micros();maxAudioWrite=max(maxAudioWrite,(uint32_t)(lastAudioWrite-started));
    if(err!=ESP_OK || n==0){Serial.println("MM_ERROR i2s_write");audioReady.store(false);return false;}
    sent+=n;
  }
  return true;
}
// Keep I2S clocks running with zero samples at speech boundaries.
bool audioSilence(size_t frames){
  memset(audioSamples,0,sizeof(audioSamples));
  while(frames){if(audioStop.load())return false;size_t n=min(frames,AUDIO_FRAMES);if(!writeAudio(n))return false;frames-=n;}
  return true;
}
float edgeEnvelope(size_t position,size_t frames,size_t fade){
  if(frames<2)return 0;
  fade=min(fade,(frames-1)/2);if(!fade)return 1;
  size_t distance=min(position,frames-1-position);
  float x=min(1.0f,float(distance)/fade);
  return x*x*(3.0f-2.0f*x);
}
bool audioSegment(float frequency,uint32_t durationMs,int amplitude) {
  uint32_t total=AUDIO_RATE*durationMs/1000,fade=AUDIO_RATE/50;
  for(uint32_t start=0;start<total;start+=AUDIO_FRAMES) {
    if(audioStop.load())return false;
    size_t count=min(size_t(total-start),AUDIO_FRAMES);
    for(size_t i=0;i<count;i++) {
      uint32_t t=start+i;float envelope=1.0f;
      if(t<fade)envelope=float(t)/fade;
      if(total-1-t<fade)envelope=float(total-1-t)/fade;
      int16_t v=int16_t(amplitude*envelope*sinf(6.28318530718f*frequency*t/AUDIO_RATE));
      audioSamples[i*2]=audioSamples[i*2+1]=v;
    }
    if(!writeAudio(count))return false;
  }
  return true;
}
// Diagnostic: precompute identical PCM, then submit the whole five-second buffer.
bool bufferedFixedTone(int amplitude){
  constexpr size_t frames=AUDIO_RATE*5,pre=AUDIO_RATE/10,post=AUDIO_RATE/5;
  constexpr size_t bytes=(frames+pre+post)*2*sizeof(int16_t),fade=AUDIO_RATE*80/1000;
  auto* pcm=static_cast<int16_t*>(ps_malloc(bytes));
  if(!pcm){Serial.println("MM_ERROR tone_buffer_memory");return false;}
  memset(pcm,0,bytes);
  for(size_t t=0;t<frames;t++){
    float envelope=edgeEnvelope(t,frames,fade);
    int16_t value=int16_t(amplitude*envelope*sinf(6.28318530718f*440*t/AUDIO_RATE));
    pcm[(pre+t)*2]=pcm[(pre+t)*2+1]=value;
  }
  uint32_t crc=esp_rom_crc32_le(0,(uint8_t*)pcm,bytes);
  if(audioStop.load()){free(pcm);return false;}
  size_t written=0;uint32_t started=millis();
  esp_err_t error=i2s_channel_write(speaker,pcm,bytes,&written,7000);
  Serial.printf("MM_DIAG_BUFFER bytes=%u written=%u error=%d elapsed_ms=%lu crc=%08lX\n",unsigned(bytes),unsigned(written),int(error),(unsigned long)(millis()-started),(unsigned long)crc);
  free(pcm);return error==ESP_OK && written==bytes;
}
// Diagnostic only: first-order 150 Hz high-pass, no gain compensation.
int16_t* highPassCopy(const SpeechJob& source){
  auto* out=static_cast<int16_t*>(ps_malloc(source.frames*4));if(!out)return nullptr;
  const float alpha=1.0f/(1.0f+6.28318530718f*150.0f/AUDIO_RATE);
  float previousInput[2]={0,0},previousOutput[2]={0,0};size_t clipped=0;
  for(size_t i=0;i<source.frames;i++)for(size_t ch=0;ch<2;ch++){
    float input=source.samples[i*2+ch];
    float value=alpha*(previousOutput[ch]+input-previousInput[ch]);
    previousInput[ch]=input;previousOutput[ch]=value;
    if(value>32767 || value<-32768)clipped++;
    out[i*2+ch]=int16_t(lroundf(fmaxf(-32768,fminf(32767,value))));
  }
  Serial.printf("MM_DIAG_HIGHPASS hz=150 clipped_samples=%u\n",unsigned(clipped));return out;
}
void audioTask(void*) {
  i2s_chan_config_t channel=I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0,I2S_ROLE_MASTER);
  channel.dma_desc_num=8;channel.dma_frame_num=480;channel.auto_clear=true;
  i2s_std_config_t config={};
  config.clk_cfg=I2S_STD_CLK_DEFAULT_CONFIG(AUDIO_RATE);
  config.slot_cfg=I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT,I2S_SLOT_MODE_STEREO);
  config.gpio_cfg.mclk=I2S_GPIO_UNUSED;config.gpio_cfg.bclk=GPIO_NUM_7;config.gpio_cfg.ws=GPIO_NUM_15;config.gpio_cfg.dout=GPIO_NUM_16;config.gpio_cfg.din=I2S_GPIO_UNUSED;
  if(i2s_new_channel(&channel,&speaker,nullptr)!=ESP_OK || i2s_channel_init_std_mode(speaker,&config)!=ESP_OK || i2s_channel_enable(speaker)!=ESP_OK){
    Serial.println("MM_ERROR i2s_init");vTaskDelete(nullptr);return;
  }
  audioReady.store(true);Serial.println("MM_AUDIO_READY: send 1 or 2 followed by Enter");
  SpeechJob cached={0,nullptr,0};
  for(;;) {
    SpeechJob job;
    int replay=0;bool localReplay=diagnosticQueue && xQueueReceive(diagnosticQueue,&replay,0)==pdTRUE;
    if(localReplay && !cached.samples){Serial.println("MM_DIAG_NO_CACHE");localReplay=false;}
    int16_t* filtered=nullptr;
    if(localReplay){job=cached;if(replay==4){filtered=highPassCopy(cached);if(!filtered){Serial.println("MM_ERROR highpass_memory");localReplay=false;}else job.samples=filtered;}}
    if(localReplay || (speechQueue && xQueueReceive(speechQueue,&job,0)==pdTRUE)){
      const bool greeting=!localReplay && job.id==0;
      bool completed=true;
      if(!greeting && !localReplay && job.id!=wantedSpeechId.load()){completed=false;if(reportedSpeechId.load()==job.id)speechStatus.store(6);}
      else{
        if(!greeting && !localReplay){reportedSpeechId.store(job.id);speechStatus.store(3);}audioPlaying.store(true);
        if(localReplay)Serial.printf("MM_DIAG_PLAY mode=%d radio_off=%d screen_frozen=%d crc=%08lX\n",diagnosticMode.load(),radioPaused.load(),screenFrozen.load(),(unsigned long)esp_rom_crc32_le(0,(uint8_t*)job.samples,job.frames*4));
        Serial.printf("MM_AUDIO_PLAY %lu frames=%u\n",(unsigned long)job.id,(unsigned)job.frames);
        maxAudioGap=maxAudioWrite=0;lastAudioWrite=0;
        size_t sent=0;const size_t total=job.frames*4;
        // 250 ms submissions preserve responsive Stop without per-frame processing.
        while(sent<total){
          if(audioStop.load() || (!greeting && !localReplay && (job.id!=wantedSpeechId.load() || (uint32_t)(millis()-lastNetworkSuccess.load())>6000))){completed=false;break;}
          size_t count=min(total-sent,size_t(AUDIO_RATE/4*4)),written=0;
          uint32_t began=micros();if(lastAudioWrite)maxAudioGap=max(maxAudioGap,(uint32_t)(began-lastAudioWrite));
          esp_err_t err=i2s_channel_write(speaker,(uint8_t*)job.samples+sent,count,&written,1000);
          lastAudioWrite=micros();maxAudioWrite=max(maxAudioWrite,(uint32_t)(lastAudioWrite-began));
          sent+=written;
          if(err!=ESP_OK || written!=count){Serial.printf("MM_ERROR speech_write error=%d bytes=%u\n",int(err),unsigned(written));audioReady.store(false);completed=false;break;}
        }
        Serial.printf("MM_SPEECH_BUFFER written=%u total=%u\n",unsigned(sent),unsigned(total));
      }
      Serial.printf("MM_AUDIO_TIMING gap_us=%lu write_us=%lu dma_ms=160\n",(unsigned long)maxAudioGap,(unsigned long)maxAudioWrite);
      if(filtered)free(filtered);
      if(greeting)free(job.samples);
      else if(!localReplay){if(cached.samples)free(cached.samples);cached={0,nullptr,0};
        // Bound diagnostic cache to leave room for a subsequent 60-second buffer.
        if(job.frames<=AUDIO_RATE*11)cached=job;else free(job.samples);}
      memset(audioSamples,0,sizeof(audioSamples));
      if(audioReady.load())for(int i=0;i<16;i++)if(!writeAudio(AUDIO_FRAMES))break;
      audioPlaying.store(false);if(greeting){greetingOutcome.store(completed?1:-1);Serial.println(completed?"MM_GREET_DONE":"MM_GREET_STOP");}
      if(!greeting && !localReplay && reportedSpeechId.load()==job.id)speechStatus.store(!audioReady.load()?5:completed?4:6);
      if(localReplay)Serial.println(completed?"MM_DIAG_DONE":"MM_DIAG_STOPPED");
      Serial.printf("MM_AUDIO_END %lu %s\n",(unsigned long)job.id,speechStates[speechStatus.load()]);
    }
    int amplitude=0;
    if(xQueueReceive(toneQueue,&amplitude,0)==pdTRUE) {
      if(!audioStop.load()) {
        audioPlaying.store(true);
        bool fixed=amplitude<0;if(fixed)amplitude=-amplitude;
        if(fixed)Serial.printf("MM_DIAG_TONE_START hz=440 ms=5000 peak=%d radio_off=%d screen_frozen=%d\n",amplitude,radioPaused.load(),screenFrozen.load());
        else Serial.printf("PLAY: 440 / 660 / 880 Hz, amplitude=%d / 32767\n",amplitude);
        bool completed=true;const float notes[]={440,660,880};
        if(fixed)completed=bufferedFixedTone(amplitude);
        else for(float frequency:notes) {
          if(!audioSegment(frequency,350,amplitude)||!audioSegment(0,150,0)){completed=false;break;}
        }
        // Drain queued sound with silence before ending the speaking expression.
        memset(audioSamples,0,sizeof(audioSamples));
        if(audioReady.load())for(int i=0;i<16;i++)if(!writeAudio(AUDIO_FRAMES))break;
        audioPlaying.store(false);
        if(fixed)Serial.println(completed && audioReady.load()?"MM_DIAG_TONE_DONE":"MM_DIAG_TONE_FAILED");
        Serial.println(completed && audioReady.load()?"DONE: audio data sent; confirm by listening":"MM_AUDIO_STOPPED_OR_ERROR");
      }
    }
    audioStop.store(false);
    if(!audioReady.load()){audioPlaying.store(false);vTaskDelete(nullptr);return;}
    memset(audioSamples,0,sizeof(audioSamples));
    if(!writeAudio(AUDIO_FRAMES)){audioPlaying.store(false);vTaskDelete(nullptr);return;}
    vTaskDelay(1);
  }
}
void requestTone(int amplitude) {
  if(!audioReady.load() || !toneQueue){Serial.println("MM_ERROR audio_not_ready");return;}
  if(audioPlaying.load() || wantedSpeechId.load()!=0 || uxQueueMessagesWaiting(toneQueue)>0){Serial.println("MM_AUDIO_BUSY");return;}
  audioStop.store(false);
  if(xQueueSend(toneQueue,&amplitude,0)!=pdTRUE)Serial.println("MM_AUDIO_BUSY");
}

void logLine(const char* s) { Serial.println(s); Serial0.println(s); }
void selectCommand(uint8_t cmd) {
  SPI.beginTransaction(SPISettings(SPI_HZ,MSBFIRST,SPI_MODE0));
  digitalWrite(PIN_CS,LOW);digitalWrite(PIN_DC,LOW);
  SPI.transfer(cmd);digitalWrite(PIN_DC,HIGH);
}
void deselect() { digitalWrite(PIN_CS,HIGH);SPI.endTransaction(); }
void command(uint8_t cmd,std::initializer_list<uint8_t> data={}) {
  selectCommand(cmd);for(uint8_t b:data)SPI.transfer(b);deselect();
}
uint8_t readRegister(uint8_t cmd) {
  selectCommand(cmd);uint8_t v=SPI.transfer(0);deselect();return v;
}
void setWindow(uint16_t x,uint16_t y,uint16_t w,uint16_t h) {
  uint16_t endX=x+w-1,endY=y+h-1;
  command(0x2A,{uint8_t(x>>8),uint8_t(x),uint8_t(endX>>8),uint8_t(endX)});
  command(0x2B,{uint8_t(y>>8),uint8_t(y),uint8_t(endY>>8),uint8_t(endY)});
}
void clearDisplay() {
  uint8_t row[640]={0};
  setWindow(0,0,320,240);selectCommand(0x2C);
  for(int y=0;y<240;++y) { SPI.writeBytes(row,sizeof(row));yield(); }
  deselect();
}
void flushFace() {
  uint8_t row[CW*2];uint16_t* pixels=face.getBuffer();
  setWindow(OX,OY,CW,CH);selectCommand(0x2C);
  for(int y=0;y<CH;++y) {
    for(int x=0;x<CW;++x) {
      uint16_t c=pixels[y*CW+x];row[x*2]=c>>8;row[x*2+1]=c&255;
    }
    SPI.writeBytes(row,sizeof(row));yield();
  }
  deselect();
}
void setState(FaceState s) {
  state=s;stateSince=millis();
  // Optional telemetry must never stall drawing while USB is powered but unread.
  const char* name=stateNames[state];
  if(Serial.availableForWrite()>=int(strlen(name)+8))Serial.printf("%s\r\n",name);
  Serial0.println(name);
}
void help() {
  logLine("MiniMate Final v1 | serial 115200 | New Line");
  logLine("1: quiet tones | 2: louder tones | STOP: stop tones");
  logLine("FACE IDLE / CURIOUS / LISTENING / THINKING / SPEAKING / HAPPY / SLEEP / OFFLINE");
  logLine("AUTO: follow Wi-Fi | HELLO: identity | p: screen power | ?: help");
  logLine("During real tone playback, SPEAKING overrides manual and Wi-Fi expressions.");
}
void handleKey(char c) {
  if(c=='1')requestTone(600);
  else if(c=='2')requestTone(1200);
  else if(c=='p'||c=='P'){char s[32];snprintf(s,sizeof(s),"POWER=%02X",readRegister(0x0A));logLine(s);}
  else if(c=='?')help();
}
// The renderer shares the approved web face's proportions and motion timing.
#include "MiniMateFace.h"
#include "AmbientLight.h"
constexpr int PIN_LIGHT=1;
AmbientLight ambient;
bool lightEnabled=false;
std::atomic<uint32_t> lastSoundMs{0};
std::atomic<bool> micSpeakingWindow{false};
void renderFace(uint32_t now) {
  drawMiniMateFace(face, state, now, lightEnabled ? ambient.brightness() : 1.0f);
  if(micSpeakingWindow.load()){face.setTextSize(2);face.setTextColor(0xffff);face.setCursor(74,119);face.print("REC");}
  flushFace();
}

// Wi-Fi v1: local dashboard provisioning over USB; authenticated LAN polling.
// The network task never touches SPI or the display buffer.
String deviceId;
std::atomic<int> networkFace{7};
std::atomic<int> appliedFace{7};
String serialLine;
std::atomic<int> lastHttpCode{0}, lastWiFiReason{0};
std::atomic<bool> networkConfigured{false};
void networkStatus() {
  Serial.printf("MM_NET {\"configured\":%s,\"wifi_status\":%d,\"ip\":\"%s\",\"http_code\":%d,\"disconnect_reason\":%d}\n",networkConfigured.load()?"true":"false",(int)WiFi.status(),WiFi.localIP().toString().c_str(),lastHttpCode.load(),lastWiFiReason.load());
}
void helloBoard() {
  Serial.printf("MM_HELLO {\"id\":\"%s\",\"chip\":\"ESP32-S3\",\"firmware\":\"minimate-final-face-v2\"}\n",deviceId.c_str());
}
bool decodeField(const String &encoded, String &result) {
  if(encoded.length()>512)return false;
  unsigned char decoded[385]; size_t length=0;
  if(encoded.length()==0){result="";return true;}
  if(mbedtls_base64_decode(decoded,sizeof(decoded)-1,&length,(const unsigned char*)encoded.c_str(),encoded.length())!=0)return false;
  for(size_t i=0;i<length;i++)if(decoded[i]==0 || decoded[i]=='\n' || decoded[i]=='\r')return false;
  decoded[length]=0;result=(char*)decoded;return true;
}
bool validLocalServer(const String &url) {
  if(!url.startsWith("http://") || url.length()>100)return false;
  String host=url.substring(7);int colon=host.indexOf(':');
  if(colon<0 || host.indexOf('/')>=0 || host.indexOf('@')>=0)return false;
  String port=host.substring(colon+1);if(port.length()==0 || port.length()>5)return false;
  for(unsigned int i=0;i<port.length();i++)if(!isDigit(port[i]))return false;
  if(port.toInt()<1 || port.toInt()>65535)return false;
  IPAddress ip;if(!ip.fromString(host.substring(0,colon)))return false;
  return ip[0]==10 || (ip[0]==192 && ip[1]==168) || (ip[0]==172 && ip[1]>=16 && ip[1]<=31);
}
// A USB request records one short utterance. RX uses a different controller from TX.
std::atomic<bool> micActive{false};
std::atomic<bool> micRequested{false},micReady{false};
// The desktop renews this short lease while a wake listener owns the USB port.
std::atomic<uint32_t> wakeUntil{0};
bool streamingWake() {
  uint32_t end = wakeUntil.load();
  return end && int32_t(end - millis()) > 0;
}
struct MicFrame { int16_t samples[128]; };
QueueHandle_t wifiFrames=nullptr, wifiRequests=nullptr;
std::atomic<uint32_t> micOwner{0};
struct WifiClip {uint32_t owner;int16_t* samples;};
QueueHandle_t wifiClips=nullptr;
std::atomic<bool> wifiRecording{false},wifiOverrun{false};
constexpr size_t preRoll=8000,frames=preRoll+16000*6;
void sendMicUSB(void* recorded){
  auto* pcm=static_cast<int16_t*>(recorded);
    uint32_t owner=micOwner.exchange(0);
    if(owner){
      auto* copy=static_cast<int16_t*>(ps_malloc(frames*2));
      if(copy)memcpy(copy,pcm,frames*2);
      WifiClip clip={owner,copy};
      if(xQueueSend(wifiClips,&clip,0)!=pdTRUE)free(copy);
      micActive.store(false);vTaskDelete(nullptr);return;
    }
    // Base64 lines tolerate interleaved text status logs.
    const uint8_t* data=(uint8_t*)pcm;size_t total=frames*2;
    Serial.printf("MM_MIC_DATA %08lX\n",(unsigned long)esp_rom_crc32_le(0,data,total));
    unsigned char encoded[257];
    for(size_t pos=0;pos<total;pos+=192){
      size_t length=0;mbedtls_base64_encode(encoded,sizeof(encoded),&length,data+pos,min(size_t(192),total-pos));
      Serial.printf("MM_PCM %.*s\n",int(length),encoded);
    }
    Serial.println("MM_MIC_END");

  micActive.store(false);vTaskDelete(nullptr);
}
// One mono mic drives a stereo I2S bus. Count changing, non-clipped samples
// rather than peak amplitude so a single spike cannot select an empty slot.
int selectMicSlot(const int32_t* raw, size_t frameCount, int current) {
  unsigned activity[2]={};
  for(size_t i=1;i<frameCount;++i){
    for(int slot=0;slot<2;++slot){
      const int32_t word=raw[2*i+slot];
      const int32_t pcm=word>>16;
      if(word!=0 && word!=raw[2*(i-1)+slot] && pcm>-32760 && pcm<32760)
        ++activity[slot];
    }
  }
  const int other=1-current;
  return activity[other]>=4 && activity[other]>2*activity[current] ? other : current;
}
void recordMicUSB(void*) {
  auto* ring=static_cast<int16_t*>(ps_malloc(preRoll*sizeof(int16_t)));
  auto* pcm=static_cast<int16_t*>(ps_malloc(frames*sizeof(int16_t)));
  i2s_chan_handle_t rx=nullptr;
  i2s_chan_config_t channel=I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_1,I2S_ROLE_MASTER);
  i2s_std_config_t config={};
  config.clk_cfg=I2S_STD_CLK_DEFAULT_CONFIG(16000);
  config.slot_cfg=I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT,I2S_SLOT_MODE_STEREO);
  config.gpio_cfg.mclk=GPIO_NUM_NC;config.gpio_cfg.bclk=GPIO_NUM_4;config.gpio_cfg.ws=GPIO_NUM_5;
  config.gpio_cfg.dout=GPIO_NUM_NC;config.gpio_cfg.din=GPIO_NUM_6;
  bool enabled=ring && pcm && i2s_new_channel(&channel,nullptr,&rx)==ESP_OK &&
    i2s_channel_init_std_mode(rx,&config)==ESP_OK && i2s_channel_enable(rx)==ESP_OK;
  if(!enabled){if(rx)i2s_del_channel(rx);free(pcm);free(ring);Serial.println("MM_MIC_ERROR init");vTaskDelete(nullptr);return;}
  gpio_pullup_dis(GPIO_NUM_6);
  gpio_pulldown_en(GPIO_NUM_6); // Keep SD defined while the I2S mic releases the bus.
  int32_t raw[256];size_t head=0,filled=0,saved=0,stable=0;
  int slot=1;
  size_t recordedBySlot[2]={};
  for(;;){
    size_t bytes=0;
    if(i2s_channel_read(rx,raw,sizeof(raw),&bytes,500)!=ESP_OK || !bytes || bytes%8){
      bool savedBeforeError=saved!=0;micReady.store(false);filled=stable=saved=0;micSpeakingWindow.store(false);
      if((micRequested.exchange(false) || savedBeforeError) && micActive.exchange(false))Serial.println("MM_MIC_ERROR read");
      continue;
    }
    const size_t frameCount=bytes/8;
    slot=selectMicSlot(raw,frameCount,slot);
    MicFrame mono;
    for(size_t i=0;i<frameCount;++i)mono.samples[i]=int16_t(raw[2*i+slot]>>16);
    if(stable<8000){
      bool varied=false,clipped=false;
      for(size_t i=0;i<frameCount;++i){int16_t sample=mono.samples[i];varied |= raw[2*i+slot]!=raw[slot];clipped |= sample<=-32760 || sample>=32760;}
      stable=(varied && !clipped)?stable+bytes/8:0;
      continue;
    }
    if(micRequested.exchange(false)){
      size_t tail=preRoll-head;
      memcpy(pcm,ring+head,tail*sizeof(int16_t));memcpy(pcm+tail,ring,head*sizeof(int16_t));
      recordedBySlot[0]=recordedBySlot[1]=0;
      saved=preRoll;micSpeakingWindow.store(true);Serial.println("MM_MIC_SPEAK");
    }
    int16_t low=INT16_MAX,high=INT16_MIN;
    const size_t savedBefore=saved;
    for(size_t i=0;i<frameCount;++i){
      int16_t sample=mono.samples[i];
      if(sample<low)low=sample;
      if(sample>high)high=sample;
      ring[head]=sample;head=(head+1)%preRoll;
      if(filled<preRoll)++filled;
      if(saved && saved<frames)pcm[saved++]=sample;
    }
    recordedBySlot[slot]+=saved-savedBefore;
    if(frameCount==128)environment.audio(mono.samples,int(high)-int(low),slot);
    if(int(high)-int(low)>700)lastSoundMs.store(millis());
    // Resume RX as soon as this playback drains, before the next Wi-Fi poll clears its ID.
    const uint32_t wanted=wantedSpeechId.load();
    const bool finished=!wanted || (reportedSpeechId.load()==wanted && speechStatus.load()==4);
    if(wifiRecording.load() && !audioPlaying.load() && finished && bytes==sizeof(raw)){
      if(xQueueSend(wifiFrames,&mono,0)!=pdTRUE)wifiOverrun.store(true);
    }
    if(streamingWake() && !micActive.load() && !audioPlaying.load() && finished){
      unsigned char encoded[345]; size_t length=0;
      mbedtls_base64_encode(encoded,sizeof(encoded),&length,(uint8_t*)mono.samples,frameCount*sizeof(int16_t));
      Serial.printf("MM_WAVE %.*s\n",int(length),encoded);
    }
    micReady.store(filled==preRoll);
    if(saved==frames){
      Serial.printf("MM_MIC_SLOTS left=%u right=%u\n",unsigned(recordedBySlot[0]),unsigned(recordedBySlot[1]));
      micSpeakingWindow.store(false);saved=0;
      if(xTaskCreatePinnedToCore(sendMicUSB,"mic-send",4096,pcm,2,nullptr,1)!=pdPASS){
        micActive.store(false);Serial.println("MM_MIC_ERROR send_task");
      }
    }
  }
}
// Owned by the serial task. The audio task consumes its own playback copy.
int16_t* greetingPCM=nullptr;
size_t greetingBytes=0;
uint32_t greetingCRC=0;
std::atomic<uint32_t> wakeFaceUntil{0};
void loadGreeting(const String& line){
  unsigned bytes=0,crc=0;
  if(sscanf(line.c_str(),"GREET LOAD %u %x",&bytes,&crc)!=2 || !bytes || bytes%2 || bytes>AUDIO_RATE*2*12){Serial.println("MM_GREET_INVALID");return;}
  if(greetingPCM && greetingCRC==crc && bytes==greetingBytes){Serial.println("MM_GREET_READY");return;}
  auto* fresh=static_cast<int16_t*>(ps_malloc(bytes));
  if(!fresh){Serial.println("MM_GREET_MEMORY");return;}
  Serial.println("MM_GREET_SEND");
  // Hardware CDC has a small RX FIFO. Pace the host with an acknowledgement per block.
  size_t received=0;
  while(received<bytes){
    size_t count=min(size_t(128),bytes-received);
    if(Serial.readBytes((uint8_t*)fresh+received,count)!=count)break;
    received+=count;
    if(received<bytes)Serial.println("MM_GREET_NEXT");
  }
  if(received!=bytes || esp_rom_crc32_le(0,(uint8_t*)fresh,bytes)!=crc){
    free(fresh);Serial.println("MM_GREET_INVALID");return;
  }
  free(greetingPCM);greetingPCM=fresh;greetingCRC=crc;greetingBytes=bytes;Serial.println("MM_GREET_READY");
}
void playGreeting(int16_t* greetingPCM,size_t greetingBytes,Print& reply){
  if(!greetingPCM || !audioReady.load() || audioPlaying.load() || wantedSpeechId.load() ){reply.println("MM_GREET_BUSY");return;}
  const size_t count=greetingBytes/2, pad=AUDIO_RATE/50;
  SpeechJob job={0,nullptr,count+2*pad};
  job.samples=static_cast<int16_t*>(ps_calloc(job.frames,4));
  if(!job.samples){reply.println("MM_GREET_MEMORY");return;}
  for(size_t i=0;i<count;i++){
    int16_t sample=int16_t(greetingPCM[i]*edgeEnvelope(i,count,pad));
    job.samples[(i+pad)*2]=job.samples[(i+pad)*2+1]=sample;
  }
  if(!speechQueue || xQueueSend(speechQueue,&job,0)!=pdTRUE){free(job.samples);reply.println("MM_GREET_BUSY");}
}
void processLine(String line) {
  line.trim();
  if(line=="LIGHT ON" || line=="LIGHT OFF"){
    const bool enable=line=="LIGHT ON";
    Preferences prefs;
    if(!prefs.begin("mm-light") || !prefs.putBool("enabled",enable)){Serial.println("MM_ERROR light_storage");return;}
    prefs.end();
    lightEnabled=enable;ambient=AmbientLight{};
    Serial.println(enable?"MM_LIGHT ON":"MM_LIGHT OFF");return;
  }
  if(line=="LIGHT"){
    Serial.printf("MM_LIGHT enabled=%d adc=%u filtered=%.0f face_pct=%.0f rest=%d\n",
      lightEnabled,analogRead(PIN_LIGHT),ambient.filtered,100*(lightEnabled?ambient.brightness():1),ambient.resting());return;
  }
  if(line.startsWith("GREET LOAD ")){loadGreeting(line);return;}
  if(line=="GREET PLAY"){playGreeting(greetingPCM,greetingBytes,Serial);return;}
  if(line=="WAKE HEARD"){wakeFaceUntil=millis()+14000;return;}
  if(line=="WAKE ON"){wakeUntil.store(millis()+3500);return;}
  if(line=="WAKE OFF"){wakeUntil.store(0);wakeFaceUntil=0;return;}
  if(line=="MIC6"){
    if(!micReady.load()){Serial.println("MM_MIC_ERROR warming_up");return;}
    if(audioPlaying.load() || wantedSpeechId.load() || micActive.exchange(true)){Serial.println("MM_MIC_ERROR busy");return;}
    micOwner.store(0);micRequested.store(true);
    return;
  }
  if(line=="HELLO"){helloBoard();networkStatus();return;}
  if(line.startsWith("DIAG ")){
    if(audioPlaying.load() || wantedSpeechId.load()!=0){Serial.println("MM_DIAG_BUSY");return;}
    int mode=line=="DIAG A"?1:line=="DIAG B"?2:line=="DIAG C"?3:line=="DIAG OFF"?0:-1;
    if(mode<0){Serial.println("MM_DIAG_BAD_MODE");return;}
    diagnosticMode.store(mode);Serial.printf("MM_DIAG_MODE %d\n",mode);return;
  }
  if(line=="FIXED"){
    if(diagnosticMode.load()!=1 || !radioPaused.load() || !screenFrozen.load()){Serial.println("MM_DIAG_NOT_READY");return;}
    requestTone(-1200);return;
  }
  if(line=="REPLAY" || line=="REPLAY HP"){
    int mode=diagnosticMode.load();
    if(!mode || audioPlaying.load() || wantedSpeechId.load()!=0 || (mode==1 && (!radioPaused.load() || !screenFrozen.load())) || (mode!=1 && radioPaused.load())){Serial.println("MM_DIAG_NOT_READY");return;}
    if(line=="REPLAY HP")mode=4;
    if(xQueueSend(diagnosticQueue,&mode,0)!=pdTRUE)Serial.println("MM_DIAG_BUSY");return;
  }
  if(line=="NET"){networkStatus();return;}
  if(line=="AUTO"){manualFace=-1;Serial.println("MM_MODE_AUTO");return;}
  if(line=="STOP") {wantedSpeechId.store(0);audioStop.store(true);if(toneQueue)xQueueReset(toneQueue);return;}
  if(line.startsWith("FACE ")) {
    String requested=line.substring(5);requested.toUpperCase();
    for(int i=0;i<8;i++)if(requested==stateNames[i]){manualFace=i;Serial.println("MM_MODE_MANUAL");return;}
    Serial.println("MM_ERROR unknown_face");return;
  }
  if(line.startsWith("CONFIG|")) {
    String fields[4];int pos=7;
    for(int i=0;i<3;i++){int sep=line.indexOf('|',pos);if(sep<0){Serial.println("MM_ERROR format");return;}fields[i]=line.substring(pos,sep);pos=sep+1;}
    fields[3]=line.substring(pos);
    String ssid,password,url;
    if(!decodeField(fields[0],ssid)||!decodeField(fields[1],password)||!decodeField(fields[2],url)||ssid.length()==0||ssid.length()>32||password.length()>63||(password.length()>0&&password.length()<8)||!validLocalServer(url)||fields[3].length()!=64){Serial.println("MM_ERROR invalid_config");return;}
    for(int i=0;i<64;i++)if(!isxdigit(fields[3][i])){Serial.println("MM_ERROR token");return;}
    Preferences p;if(!p.begin("minimate",false)){Serial.println("MM_ERROR storage");return;}
    // Invalidate first. A partial write must never become an apparently valid profile.
    p.putBool("valid",false);
    bool saved=p.putString("ssid",ssid)>0;
    p.putString("pass",password);
    saved=saved && p.getString("pass")==password;
    saved=saved && p.putString("url",url)>0;
    saved=saved && p.putString("token",fields[3])>0;
    if(saved)p.putBool("valid",true);p.end();
    if(!saved){Serial.println("MM_ERROR storage");return;}
    Serial.println("MM_CONFIG_OK");Serial.flush();delay(350);ESP.restart();
  } else if(line.length()==1)handleKey(line[0]);
}
bool fetchSpeech(const String& url,const String& token,uint32_t id,SpeechJob& job){
  WiFiClient client;HTTPClient http;http.setConnectTimeout(1500);http.setTimeout(3000);
  if(!http.begin(client,url+"/device/audio/"+String(id)))return false;
  http.addHeader("Authorization","Bearer "+token);http.addHeader("X-MiniMate-Device",deviceId);
  const char* headers[]={"X-Audio-CRC32","Content-Type"};http.collectHeaders(headers,2);
  uint32_t downloadStart=millis();int code=http.GET(),bytes=http.getSize();
  String expectedCRC=http.header("X-Audio-CRC32");
  if(code!=200 || bytes<=0 || bytes>int(AUDIO_RATE*2*60) || bytes%2){http.end();return false;}
  const bool mp3=http.header("Content-Type")=="audio/mpeg";
  // A 64 kb/s MPEG-2 Layer III frame at 24 kHz is 192 bytes / 576 samples.
  if(mp3 && (bytes%192 || bytes>int((AUDIO_RATE*60/576+4)*192))){http.end();return false;}
  size_t frames=mp3?size_t(bytes)/192*576:size_t(bytes)/2;
  const size_t pre=AUDIO_RATE/10,post=AUDIO_RATE/4;
  size_t outputFrames=frames+pre+post;
  auto* pcm=static_cast<int16_t*>(ps_malloc(outputFrames*4));if(!pcm){Serial.println("MM_ERROR speech_buffer_memory");http.end();return false;}
  // Place compressed input after the mono decode area. Stereo expansion reuses it afterwards.
  uint8_t* wire=mp3?reinterpret_cast<uint8_t*>(pcm+frames):reinterpret_cast<uint8_t*>(pcm);
  size_t received=0;uint32_t start=millis(),lastProgress=start;auto* stream=http.getStreamPtr();
  while(received<size_t(bytes) && (uint32_t)(millis()-start)<45000 && (uint32_t)(millis()-lastProgress)<5000 && WiFi.status()==WL_CONNECTED && wantedSpeechId.load()==id && !audioStop.load()){
    int available=stream->available();
    if(available>0){size_t count=min(size_t(available),size_t(bytes)-received);if(count>4096)count=4096;int n=stream->read(wire+received,count);if(n>0){received+=n;lastProgress=millis();}else break;}
    else if(!http.connected())break;
    else vTaskDelay(1);
  }
  http.end();if(received!=size_t(bytes)){free(pcm);return false;}
  uint32_t crc=esp_rom_crc32_le(0,wire,bytes);
  if(expectedCRC.length()!=8 || crc!=strtoul(expectedCRC.c_str(),nullptr,16)){Serial.println("MM_ERROR audio_crc");free(pcm);return false;}
  Serial.printf("MM_AUDIO_CRC PASS %08lX download_ms=%lu\n",(unsigned long)crc,(unsigned long)(millis()-downloadStart));
  if(mp3){
    static mp3dec_t decoder;
    static int16_t decoded[MINIMP3_MAX_SAMPLES_PER_FRAME];
    mp3dec_init(&decoder);
    size_t offset=0,samples=0;
    while(offset<received){
      mp3dec_frame_info_t info={};
      const int n=mp3dec_decode_frame(&decoder,wire+offset,received-offset,decoded,&info);
      if(n!=576 || info.frame_bytes!=192 || info.channels!=1 || info.hz!=AUDIO_RATE || samples+size_t(n)>frames || wantedSpeechId.load()!=id){
        free(pcm);return false;
      }
      memcpy(pcm+samples,decoded,n*sizeof(int16_t));samples+=n;offset+=info.frame_bytes;
    }
  }
  // Expand backwards in the same allocation: unread mono data cannot be overwritten.
  for(size_t n=frames;n>0;--n){
    size_t i=n-1;int16_t value=int16_t(pcm[i]*edgeEnvelope(i,frames,AUDIO_RATE*40/1000));
    pcm[(pre+i)*2]=pcm[(pre+i)*2+1]=value;
  }
  memset(pcm,0,pre*4);memset(pcm+(pre+frames)*2,0,post*4);
  job={id,pcm,outputFrames};Serial.printf("MM_AUDIO_BUFFERED %lu bytes=%d\n",(unsigned long)id,bytes);return true;
}
// Owns the HTTP download and PCM allocation; the result queue transfers ownership.
void downloadTask(void*) {
  Preferences p;p.begin("minimate",true);
  String url=p.getString("url"),token=p.getString("token");p.end();
  for(;;){
    uint32_t id;
    if(xQueueReceive(downloadRequests,&id,portMAX_DELAY)!=pdTRUE)continue;
    SpeechJob result={id,nullptr,0};
    if(wantedSpeechId.load()==id)fetchSpeech(url,token,id,result);
    if(xQueueSend(downloadResults,&result,portMAX_DELAY)!=pdTRUE && result.samples)free(result.samples);
  }
}
// One TCP owner keeps socket writes out of the I2S task. Only a server-requested
// microphone session may send frames. USB commands retain their original transport.
void wifiMicTask(void*) {
  Preferences prefs;prefs.begin("minimate",true);
  String base=prefs.getString("url"),token=prefs.getString("token");prefs.end();
  int colon=base.lastIndexOf(':');
  String host=base.substring(7,colon);
  int port=base.substring(colon+1).toInt();
  char key[33];uint32_t generation=0;
  int16_t* cached=nullptr;unsigned cachedBytes=0,cachedCRC=0;
  for(;;){
    if(xQueueReceive(wifiRequests,key,portMAX_DELAY)!=pdTRUE)continue;
    WiFiClient link;link.setTimeout(2000);
    if(!link.connect(host.c_str(),port,1500))continue;
    link.setNoDelay(true);
    link.printf("GET /device/mic HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: minimate-mic\r\nConnection: Upgrade\r\nAuthorization: Bearer %s\r\nX-MiniMate-Device: %s\r\nX-Mic-Session: %s\r\n\r\n",host.c_str(),port,token.c_str(),deviceId.c_str(),key);
    if(!link.readStringUntil('\n').startsWith("HTTP/1.1 101"))continue;
    while(link.connected()){String h=link.readStringUntil('\n');h.trim();if(!h.length())break;}
    bool greetingPlaying=false;
    wifiOverrun.store(false);xQueueReset(wifiFrames);
    if(++generation==0)++generation;
    uint32_t renewed=millis();
    while(link.connected() && !wifiOverrun.load()){
      if(link.available()){
        String cmd=link.readStringUntil('\n');cmd.trim();
        if(cmd=="HELLO")link.printf("MM_HELLO {\"id\":\"%s\"}\n",deviceId.c_str());
        else if(cmd=="AUTO")manualFace.store(-1);
        else if(cmd=="WAKE HEARD")wakeFaceUntil.store(millis()+14000);
        else if(cmd=="WAKE OFF")break;
        else if(cmd=="WAKE ON"){renewed=millis();wifiRecording.store(true);}
        else if(cmd=="MIC6"){
          if(!micReady.load() || audioPlaying.load() || wantedSpeechId.load() || micActive.exchange(true))link.println("MM_MIC_ERROR unavailable");
          else {micOwner.store(generation);micRequested.store(true);link.println("MM_MIC_SPEAK");}
        }else if(cmd=="GREET PLAY"){
          greetingOutcome.store(0);playGreeting(cached,cachedBytes,link);greetingPlaying=true;
        }else if(cmd.startsWith("GREET LOAD ")){
          unsigned n=0,crc=0;
          if(sscanf(cmd.c_str(),"GREET LOAD %u %x",&n,&crc)!=2 || !n || n%2 || n>AUDIO_RATE*2*12)break;
          if(!cached || n!=cachedBytes || crc!=cachedCRC){
            auto* fresh=static_cast<int16_t*>(ps_malloc(n));if(!fresh)break;
            link.println("MM_GREET_SEND");
            unsigned pos=0;
            while(pos<n){
              size_t count=min(size_t(4096),size_t(n-pos));
              if(link.readBytes((uint8_t*)fresh+pos,count)!=count)break;
              pos+=count;if(pos<n)link.println("MM_GREET_NEXT");
            }
            if(pos!=n || esp_rom_crc32_le(0,(uint8_t*)fresh,n)!=crc){free(fresh);break;}
            free(cached);cached=fresh;cachedBytes=n;cachedCRC=crc;
          }
          link.println("MM_GREET_READY");renewed=millis();
        }
      }
      if(greetingPlaying && greetingOutcome.load()){
        link.println(greetingOutcome.load()>0?"MM_GREET_DONE":"MM_GREET_STOP");greetingPlaying=false;
      }
      WifiClip clip;
      if(xQueueReceive(wifiClips,&clip,0)==pdTRUE){
        if(clip.owner==generation && clip.samples){
          const uint8_t* data=(const uint8_t*)clip.samples;
          link.printf("MM_MIC_DATA %08lX\n",(unsigned long)esp_rom_crc32_le(0,data,frames*2));
          for(size_t pos=0;pos<frames*2 && link.connected();pos+=192){
            unsigned char encoded[257];size_t length=0;
            mbedtls_base64_encode(encoded,sizeof(encoded),&length,data+pos,min(size_t(192),frames*2-pos));
            if(!link.printf("MM_PCM %.*s\n",int(length),encoded))break;
          }
          link.println("MM_MIC_END");
        }else if(clip.owner==generation)link.println("MM_MIC_ERROR memory");
        free(clip.samples);
      }
      if(millis()-renewed>15000)break;
      // Batch ~64 ms per write instead of transmitting 125 small TCP packets/s.
      if(uxQueueMessagesWaiting(wifiFrames)>=8){
        char batch[8*354];size_t used=0;
        for(int n=0;n<8;n++){
          MicFrame frame;if(xQueueReceive(wifiFrames,&frame,0)!=pdTRUE)break;
          memcpy(batch+used,"MM_WAVE ",8);used+=8;
          size_t length=0;
          mbedtls_base64_encode((uint8_t*)batch+used,sizeof(batch)-used,&length,(uint8_t*)frame.samples,sizeof(frame.samples));
          used+=length;batch[used++]='\n';
        }
        if(link.write((uint8_t*)batch,used)!=used)break;
      }else vTaskDelay(pdMS_TO_TICKS(4));

    }
    wifiRecording.store(false);wakeFaceUntil.store(0);link.stop();
  }
}
// Acknowledge only the exact sector whose contents the Mac has committed.
bool syncJournal(const String& url,const String& token){
  static uint8_t sector[4096];
  for(unsigned n=0;n<4;++n){
    int index=journal.copySector(sector);
    if(index<0)return true;
    WiFiClient client;HTTPClient http;
    http.setConnectTimeout(1500);http.setTimeout(3500);
    if(!http.begin(client,url+"/device/environment"))return false;
    http.addHeader("Authorization","Bearer "+token);
    http.addHeader("X-MiniMate-Device",deviceId);
    http.addHeader("Content-Type","application/octet-stream");
    char expected[24];
    snprintf(expected,sizeof expected,"STORED %08lx",(unsigned long)esp_rom_crc32_le(0,sector,sizeof sector));
    http.addHeader("X-MM-CRC32",expected+7);
    int code=http.POST(sector,sizeof sector);
    bool stored=code==200 && http.getString()==expected;
    http.end();
    if(!stored)return false;
    journal.acknowledge(index);
  }
  return false; // continue draining in the following poll
}
void networkTask(void*) {
  Preferences p;p.begin("minimate",true);
  bool valid=p.getBool("valid",false);String ssid=p.getString("ssid"),password=p.getString("pass"),url=p.getString("url"),token=p.getString("token");p.end();
  if(!valid || !validLocalServer(url)){Serial.println("MM_NEEDS_CONFIG");vTaskDelete(nullptr);return;}
  downloadRequests=xQueueCreate(1,sizeof(uint32_t));downloadResults=xQueueCreate(1,sizeof(SpeechJob));
  if(!downloadRequests || !downloadResults || xTaskCreatePinnedToCore(downloadTask,"minimate-download",32768,nullptr,1,nullptr,0)!=pdPASS){Serial.println("MM_ERROR download_task");vTaskDelete(nullptr);return;}
  wifiFrames=xQueueCreate(64,sizeof(MicFrame));wifiRequests=xQueueCreate(1,33);wifiClips=xQueueCreate(2,sizeof(WifiClip));
  bool micTransport=wifiFrames && wifiRequests && wifiClips && xTaskCreatePinnedToCore(wifiMicTask,"wifi-mic",12288,nullptr,2,nullptr,0)==pdPASS;
  networkConfigured.store(true);
  WiFi.onEvent([](arduino_event_id_t event,arduino_event_info_t info){lastWiFiReason.store(info.wifi_sta_disconnected.reason);Serial.printf("MM_WIFI_DISCONNECTED reason=%u\n",unsigned(info.wifi_sta_disconnected.reason));},ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);WiFi.setSleep(false);
  // Scan once before connecting; disclose only whether the configured SSID is visible.
  int found=WiFi.scanNetworks(),matches=0,best=-127,channel=0,auth=-1;
  for(int i=0;i<found;i++)if(WiFi.SSID(i)==ssid){matches++;if(WiFi.RSSI(i)>best){best=WiFi.RSSI(i);channel=WiFi.channel(i);auth=(int)WiFi.encryptionType(i);}}
  Serial.printf("MM_SCAN {\"networks\":%d,\"configured_ssid_matches\":%d,\"rssi\":%d,\"channel\":%d,\"auth\":%d}\n",found,matches,best,channel,auth);
  WiFi.scanDelete();WiFi.begin(ssid.c_str(),password.c_str());
  configTime(0,0,"pool.ntp.org","time.cloudflare.com");
  uint32_t acknowledgedSecond=UINT32_MAX,flushAt=0;
  int64_t syncedDay=-1;
  bool draining=true,firstJournalPoll=true;
  wifi_power_t originalPower=WiFi.getTxPower();bool lowPower=false;
  uint32_t lastSuccess=0,lastRetry=millis(),lastLog=0,lastSpeechId=0,lastDownloadAttempt=0;
  SpeechJob pending={0,nullptr,0};uint32_t inFlight=0;
  for(;;) {
    if(diagnosticMode.load()==1){
      if(!radioPaused.load()){WiFi.setAutoReconnect(false);WiFi.disconnect(false,false);WiFi.mode(WIFI_OFF);radioPaused.store(true);Serial.println("MM_DIAG_RADIO_OFF");}
      vTaskDelay(pdMS_TO_TICKS(50));continue;
    }
    if(radioPaused.load()){WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);WiFi.setSleep(false);WiFi.begin(ssid.c_str(),password.c_str());radioPaused.store(false);Serial.println("MM_DIAG_RADIO_RESTORED");}
    SpeechJob result;
    if(xQueueReceive(downloadResults,&result,0)==pdTRUE){
      inFlight=0;lastDownloadAttempt=result.samples?0:millis();
      if(result.samples){pending=result;lastSpeechId=result.id;}
      else Serial.printf("MM_AUDIO_RETRY %lu\n",(unsigned long)result.id);
    }
    if(WiFi.status()==WL_CONNECTED) {
      int rssi=WiFi.RSSI();
      if(rssi<0 && !lowPower && rssi>=-65)lowPower=WiFi.setTxPower(WIFI_POWER_2dBm);
      else if(lowPower && rssi<-74 && WiFi.setTxPower(originalPower))lowPower=false;
      WiFiClient client;HTTPClient http;http.setConnectTimeout(1500);http.setTimeout(1500);
      if(http.begin(client,url+"/device/poll")) {
        http.addHeader("Authorization","Bearer "+token);http.addHeader("Content-Type","application/json");
        const char* names[]={"X-MiniMate-Mic","X-MM-Journal"};http.collectHeaders(names,2);
        String payload="{\"wifiMic\":"+String(micTransport?"true":"false")+",\"id\":\""+deviceId+"\",\"applied\":\""+String(stateNames[appliedFace.load()])+"\",\"protocol\":2,\"audioCodec\":\"mp3-64k\",\"audioId\":"+String(reportedSpeechId.load())+",\"audioStatus\":\""+String(speechStates[speechStatus.load()])+"\"}";
        payload.remove(payload.length()-1);
        uint32_t sentSecond=acknowledgedSecond;
        if(journal.ready())journal.status(payload);
        else sentSecond=environment.append(payload,acknowledgedSecond);
        payload+='}';
        uint32_t requestMs=esp_timer_get_time()/1000;
        int code=http.POST(payload);lastHttpCode.store(code);
        if(code==200){
          acknowledgedSecond=sentSecond;
          if(journal.ready()){
            unsigned long long utc,start,end;
            String config=http.header("X-MM-Journal");
            if(sscanf(config.c_str(),"%llu,%llu,%llu",&utc,&start,&end)==3 && utc>1600000000000ULL){
              journal.configure(start,end,utc,requestMs);
              int64_t day=start && utc>=start?(utc-start)/86400000ULL:-1;
              bool reconnected=lastSuccess && millis()-lastSuccess>6000;
              if(firstJournalPoll || reconnected || day!=syncedDay){
                flushAt=millis()+(firstJournalPoll?12000:3500);
                firstJournalPoll=false;syncedDay=day;
              }
            }
          }
          String key=http.header("X-MiniMate-Mic");
          if(micTransport && key.length()==32){char request[33];key.toCharArray(request,sizeof(request));xQueueOverwrite(wifiRequests,request);}
          String reply=http.getString();reply.trim();int separator=reply.indexOf('|');
          String next=separator<0?reply:reply.substring(0,separator);
          uint32_t requested=separator<0?0:strtoul(reply.substring(separator+1).c_str(),nullptr,10);
          for(int i=0;i<8;i++)if(next==stateNames[i]){networkFace.store(i);lastSuccess=millis();lastNetworkSuccess.store(lastSuccess);break;}
          wantedSpeechId.store(requested);
          if(pending.samples){
            if(requested==pending.id && audioReady.load() && !audioPlaying.load()){
              speechStatus.store(2);
              if(xQueueSend(speechQueue,&pending,0)==pdTRUE){pending.samples=nullptr;}
            }else if(requested!=pending.id){free(pending.samples);pending.samples=nullptr;speechStatus.store(6);}
          }
          if(requested && requested!=lastSpeechId && !inFlight && !pending.samples && !audioPlaying.load() && (lastDownloadAttempt==0 || (uint32_t)(millis()-lastDownloadAttempt)>=2000)){
            reportedSpeechId.store(requested);speechStatus.store(1);
            if(!audioReady.load() || !speechQueue){lastSpeechId=requested;speechStatus.store(5);}
            else if(xQueueSend(downloadRequests,&requested,0)==pdTRUE){inFlight=requested;lastDownloadAttempt=millis();}
          }
        }
        http.end();
        if(journal.ready() && code==200){
          if(flushAt && int32_t(millis()-flushAt)>=0){journal.seal();draining=true;flushAt=0;}
          if(draining)draining=!syncJournal(url,token);
        }
      }
    }else if((uint32_t)(millis()-lastRetry)>60000){if(lowPower){WiFi.setTxPower(originalPower);lowPower=false;}WiFi.reconnect();lastRetry=millis();}
    if(lastSuccess==0 || (uint32_t)(millis()-lastSuccess)>6000){networkFace.store(OFFLINE);wantedSpeechId.store(0);
      // Retain a verified download until a fresh poll confirms or cancels its job.
    }
    if((uint32_t)(millis()-lastLog)>5000){
      if(Serial.availableForWrite()>=128)networkStatus();
      lastLog=millis();
    }
    if(inFlight){SpeechJob available;xQueuePeek(downloadResults,&available,pdMS_TO_TICKS(350));}
    else {
      int face=networkFace.load();
      bool interacting=wifiRecording.load() || face==LISTENING || face==THINKING || face==SPEAKING;
      vTaskDelay(pdMS_TO_TICKS(interacting?150:350));
    }
  }
}

void setup() {
  Serial.begin(115200);Serial0.begin(115200);delay(1200);
  if(!face.getBuffer()) {logLine("ERROR: canvas allocation failed");while(true)delay(1000);}
  analogReadResolution(12);
  analogSetPinAttenuation(PIN_LIGHT,ADC_11db);
  Preferences prefs;
  if(prefs.begin("mm-light",true)){lightEnabled=prefs.getBool("enabled",false);prefs.end();}
  pinMode(PIN_CS,OUTPUT);digitalWrite(PIN_CS,HIGH);
  pinMode(PIN_DC,OUTPUT);digitalWrite(PIN_DC,HIGH);
  pinMode(PIN_RST,OUTPUT);
  SPI.begin(PIN_CLK,PIN_MISO,PIN_MOSI,PIN_CS);
  digitalWrite(PIN_RST,HIGH);delay(20);digitalWrite(PIN_RST,LOW);delay(100);
  digitalWrite(PIN_RST,HIGH);delay(200);
  command(0x01);delay(200); // Software reset
  command(0x28);           // Display off during setup
  command(0xC0,{0x23});    // Power control 1
  command(0xC1,{0x10});    // Power control 2
  command(0xC5,{0x3E,0x28}); // VCOM control 1
  command(0xC7,{0x86});    // VCOM control 2
  command(0xB1,{0x00,0x18}); // Frame rate
  command(0xB6,{0x08,0x82,0x27}); // Display function control
  command(0x36,{0x28});    // Landscape + BGR
  command(0x3A,{0x55});    // RGB565, 16-bit pixels
  command(0x20);           // Inversion off
  command(0x11);delay(200); // Exit sleep, wait for power circuitry
  command(0x13);delay(20);  // Normal display mode
  command(0x29);delay(100); // Display on

  clearDisplay();help();setState(OFFLINE);
  char id[20];snprintf(id,sizeof(id),"MM-%012llX",(unsigned long long)(ESP.getEfuseMac() & 0xFFFFFFFFFFFFULL));deviceId=id;helloBoard();
  environment.begin();
  Serial.printf("MM_JOURNAL %s\n",journal.begin(environment)?"ready":"unavailable");
  diagnosticQueue=xQueueCreate(1,sizeof(int));
  toneQueue=xQueueCreate(1,sizeof(int));speechQueue=xQueueCreate(1,sizeof(SpeechJob));
  if(!toneQueue || xTaskCreatePinnedToCore(audioTask,"minimate-audio",4096,nullptr,4,nullptr,1)!=pdPASS)Serial.println("MM_ERROR audio_task");
  if(xTaskCreatePinnedToCore(recordMicUSB,"mic-rx",6144,nullptr,3,nullptr,1)!=pdPASS)Serial.println("MM_MIC_ERROR task");
  if(xTaskCreatePinnedToCore(networkTask,"minimate-net",8192,nullptr,1,nullptr,0)!=pdPASS)Serial.println("MM_ERROR network_task");
  char s[40];snprintf(s,sizeof(s),"Startup POWER=%02X",readRegister(0x0A));logLine(s);
}
void loop() {
  while(Serial.available()) {
    char c=char(Serial.read());
    if(c=='\n'){processLine(serialLine);serialLine="";}
    else if(c!='\r'){if(serialLine.length()<1024)serialLine+=c;else{serialLine="";Serial.println("MM_ERROR line_too_long");}}
  }
  bool frozen=diagnosticMode.load()==1 || diagnosticMode.load()==2;screenFrozen.store(frozen);
  if(frozen){delay(5);return;}
  int next=micSpeakingWindow.load()?LISTENING:audioPlaying.load()?SPEAKING:((streamingWake() && int32_t(wakeFaceUntil-millis())>0 && wakeFaceUntil)?LISTENING:(manualFace>=0?manualFace.load():networkFace.load()));
  uint32_t now=millis();
  const bool frameDue=now-lastFrame>=100;
  const int lightAdc=frameDue?analogRead(PIN_LIGHT):0;
  if(lightEnabled && frameDue){
    const bool quietIdle=next==IDLE && manualFace<0 && micReady.load() &&
      now-lastSoundMs.load()>200 && !wantedSpeechId.load();
    ambient.sample(lightAdc,quietIdle,now-lastFrame);
  }
  if(lightEnabled && manualFace<0 && next==IDLE && ambient.resting())next=SLEEPING;
  if(next!=int(state)){demo=false;setState(FaceState(next));}
  if(frameDue){
    lastFrame=now;renderFace(now);appliedFace.store(int(state));
    environment.screen(lightAdc,ambient.filtered,100*(lightEnabled?ambient.brightness():1.0f),
      lightEnabled,ambient.dark,ambient.resting(),int(state),audioPlaying.load(),manualFace.load()>=0);
  }
  delay(1);
}

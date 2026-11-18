#include <Arduino.h>
#include <WiFi.h>
#include <driver/i2s_std.h>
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
const uint16_t BLACK=0x0000, CYAN=0x2EFD, DIM=0x126A, AMBER=0xFD20;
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
struct SpeechJob {uint32_t id;int16_t* samples;size_t frames;};
QueueHandle_t speechQueue=nullptr,downloadRequests=nullptr,downloadResults=nullptr;
std::atomic<uint32_t> wantedSpeechId{0},reportedSpeechId{0};
std::atomic<int> speechStatus{0};
const char* speechStates[]={"idle","downloading","queued","playing","done","error","cancelled"};
std::atomic<uint32_t> lastNetworkSuccess{0};
std::atomic<bool> audioReady{false},audioPlaying{false},audioStop{false};
int manualFace=-1; // -1 follows Wi-Fi; explicit FACE command overrides until AUTO.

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
  constexpr size_t frames=AUDIO_RATE*5,bytes=frames*2*sizeof(int16_t),fade=AUDIO_RATE/50;
  auto* pcm=static_cast<int16_t*>(ps_malloc(bytes));
  if(!pcm){Serial.println("MM_ERROR tone_buffer_memory");return false;}
  for(size_t t=0;t<frames;t++){
    float envelope=1.0f;
    if(t<fade)envelope=float(t)/fade;
    if(frames-1-t<fade)envelope=float(frames-1-t)/fade;
    int16_t value=int16_t(amplitude*envelope*sinf(6.28318530718f*440*t/AUDIO_RATE));
    pcm[t*2]=pcm[t*2+1]=value;
  }
  uint32_t crc=esp_rom_crc32_le(0,(uint8_t*)pcm,bytes);
  if(audioStop.load()){free(pcm);return false;}
  size_t written=0;uint32_t started=millis();
  esp_err_t error=i2s_channel_write(speaker,pcm,bytes,&written,7000);
  Serial.printf("MM_DIAG_BUFFER bytes=%u written=%u error=%d elapsed_ms=%lu crc=%08lX\n",unsigned(bytes),unsigned(written),int(error),(unsigned long)(millis()-started),(unsigned long)crc);
  free(pcm);return error==ESP_OK && written==bytes;
}
void audioTask(void*) {
  i2s_chan_config_t channel=I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_AUTO,I2S_ROLE_MASTER);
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
    if(localReplay)job=cached;
    if(localReplay || (speechQueue && xQueueReceive(speechQueue,&job,0)==pdTRUE)){
      bool completed=true;
      if(!localReplay && job.id!=wantedSpeechId.load()){completed=false;if(reportedSpeechId.load()==job.id)speechStatus.store(6);}
      else{
        if(!localReplay){reportedSpeechId.store(job.id);speechStatus.store(3);}audioPlaying.store(true);
        if(localReplay)Serial.printf("MM_DIAG_PLAY mode=%d radio_off=%d screen_frozen=%d crc=%08lX\n",diagnosticMode.load(),radioPaused.load(),screenFrozen.load(),(unsigned long)esp_rom_crc32_le(0,(uint8_t*)job.samples,job.frames*2));
        Serial.printf("MM_AUDIO_PLAY %lu frames=%u\n",(unsigned long)job.id,(unsigned)job.frames);
        maxAudioGap=maxAudioWrite=0;lastAudioWrite=0;
        for(size_t start=0;start<job.frames;start+=AUDIO_FRAMES){
          if(audioStop.load() || (!localReplay && (job.id!=wantedSpeechId.load() || (uint32_t)(millis()-lastNetworkSuccess.load())>6000))){completed=false;break;}
          size_t count=min(job.frames-start,AUDIO_FRAMES);
          for(size_t i=0;i<count;i++){
            size_t position=start+i;float envelope=1.0f;
            // Five-millisecond ramps remove abrupt utterance start/end transitions.
            if(position<120)envelope=float(position)/120;
            if(job.frames-1-position<120)envelope=min(envelope,float(job.frames-1-position)/120);
            audioSamples[2*i]=audioSamples[2*i+1]=int16_t(job.samples[position]*envelope);
          }
          if(!writeAudio(count)){completed=false;break;}
        }
      }
      Serial.printf("MM_AUDIO_TIMING gap_us=%lu write_us=%lu dma_ms=160\n",(unsigned long)maxAudioGap,(unsigned long)maxAudioWrite);
      if(!localReplay){if(cached.samples)free(cached.samples);cached=job;}
      memset(audioSamples,0,sizeof(audioSamples));
      if(audioReady.load())for(int i=0;i<16;i++)if(!writeAudio(AUDIO_FRAMES))break;
      audioPlaying.store(false);if(!localReplay && reportedSpeechId.load()==job.id)speechStatus.store(!audioReady.load()?5:completed?4:6);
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
  logLine(stateNames[state]);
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
void eye(int cx,int cy,int w,int h,uint16_t color) {
  int radius=min(18,min(w,h)/2);
  face.fillRoundRect(cx-w/2,cy-h/2,w,h,radius,color);
}
void happyEye(int cx,uint16_t color) {
  // Thick upside-down U, clipped at its bottom by the black canvas.
  face.fillRoundRect(cx-32,29,64,60,26,color);
  face.fillRoundRect(cx-21,43,42,56,20,BLACK);
  face.fillRect(cx-34,71,68,30,BLACK);
}
void renderFace(uint32_t now) {
  face.fillScreen(BLACK);
  float t=(now-stateSince)/1000.0f;
  int dx=0,dy=int(2*sinf(t*1.5f));
  int leftH=76,rightH=76,w=62;
  uint16_t color=CYAN;
  if(state==IDLE)dx=int(3*sinf(t*0.65f));
  if(state==CURIOUS) {dx=9;leftH=57;rightH=90;dy=-3;}
  if(state==LISTENING) {w=70;leftH=rightH=88;dy=0;}
  if(state==THINKING) {dx=-9;dy=-9;leftH=rightH=52;}
  if(state==SPEAKING) {leftH=rightH=68+int(3*sinf(t*4));}
  if(state==SLEEPING) {leftH=rightH=7;color=DIM;dy=8;}
  if(state==OFFLINE) {leftH=rightH=42;color=AMBER;dy=7;}
  // Blink every ~4 seconds in ordinary awake states, no delay() blocking.
  if(state==IDLE||state==CURIOUS||state==LISTENING||state==SPEAKING) {
    uint32_t phase=(now-stateSince)%4200;
    if(phase>3900) {
      float k=fabsf(float(int(phase)-4050))/150.0f;
      leftH=max(6,int(leftH*k));rightH=max(6,int(rightH*k));
    }
  }
  if(state==HAPPY) {happyEye(78,color);happyEye(178,color);}
  else {eye(78+dx,62+dy,w,leftH,color);eye(178+dx,62+dy,w,rightH,color);}
  if(state==LISTENING) {
    face.drawRoundRect(109,115,38,16,8,CYAN);
    face.fillCircle(128,123,3,CYAN); // A steady recording indicator, not fake input level.
  } else if(state==THINKING) {
    int active=int(t*3)%3;
    for(int i=0;i<3;++i)face.fillCircle(110+i*18,123,i==active?4:2,i==active?CYAN:DIM);
  } else if(state==SPEAKING) {
    for(int i=0;i<5;++i) {
      int h=5+int((sinf(t*8+i*1.3f)+1)*7);
      face.fillRoundRect(104+i*10,123-h/2,6,h,3,CYAN);
    }
  } else if(state==HAPPY) {
    face.fillRoundRect(108,109,40,23,11,CYAN);
    face.fillRect(106,107,44,12,BLACK);
  } else if(state==OFFLINE) {
    face.drawLine(119,116,137,130,AMBER);face.drawLine(119,130,137,116,AMBER);
  }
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
  Serial.printf("MM_HELLO {\"id\":\"%s\",\"chip\":\"ESP32-S3\",\"firmware\":\"minimate-final-v1\"}\n",deviceId.c_str());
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
void processLine(String line) {
  line.trim();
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
  if(line=="REPLAY"){
    int mode=diagnosticMode.load();
    if(!mode || audioPlaying.load() || wantedSpeechId.load()!=0 || (mode==1 && (!radioPaused.load() || !screenFrozen.load())) || (mode!=1 && radioPaused.load())){Serial.println("MM_DIAG_NOT_READY");return;}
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
  const char* headers[]={"X-Audio-CRC32"};http.collectHeaders(headers,1);
  uint32_t downloadStart=millis();int code=http.GET(),bytes=http.getSize();
  String expectedCRC=http.header("X-Audio-CRC32");
  if(code!=200 || bytes<=0 || bytes>int(AUDIO_RATE*2*60) || bytes%2){http.end();return false;}
  auto* pcm=static_cast<int16_t*>(ps_malloc(bytes));if(!pcm){http.end();return false;}
  size_t received=0;uint32_t start=millis(),lastProgress=start;auto* stream=http.getStreamPtr();
  while(received<size_t(bytes) && (uint32_t)(millis()-start)<45000 && (uint32_t)(millis()-lastProgress)<5000 && WiFi.status()==WL_CONNECTED && wantedSpeechId.load()==id && !audioStop.load()){
    int available=stream->available();
    if(available>0){size_t count=min(size_t(available),size_t(bytes)-received);if(count>4096)count=4096;int n=stream->read(reinterpret_cast<uint8_t*>(pcm)+received,count);if(n>0){received+=n;lastProgress=millis();}else break;}
    else if(!http.connected())break;
    vTaskDelay(1);
  }
  http.end();if(received!=size_t(bytes)){free(pcm);return false;}
  uint32_t crc=esp_rom_crc32_le(0,reinterpret_cast<const uint8_t*>(pcm),bytes);
  if(expectedCRC.length()!=8 || crc!=strtoul(expectedCRC.c_str(),nullptr,16)){Serial.println("MM_ERROR audio_crc");free(pcm);return false;}
  Serial.printf("MM_AUDIO_CRC PASS %08lX download_ms=%lu\n",(unsigned long)crc,(unsigned long)(millis()-downloadStart));
  job={id,pcm,size_t(bytes)/2};Serial.printf("MM_AUDIO_BUFFERED %lu bytes=%d\n",(unsigned long)id,bytes);return true;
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
void networkTask(void*) {
  Preferences p;p.begin("minimate",true);
  bool valid=p.getBool("valid",false);String ssid=p.getString("ssid"),password=p.getString("pass"),url=p.getString("url"),token=p.getString("token");p.end();
  if(!valid || !validLocalServer(url)){Serial.println("MM_NEEDS_CONFIG");vTaskDelete(nullptr);return;}
  downloadRequests=xQueueCreate(1,sizeof(uint32_t));downloadResults=xQueueCreate(1,sizeof(SpeechJob));
  if(!downloadRequests || !downloadResults || xTaskCreatePinnedToCore(downloadTask,"minimate-download",8192,nullptr,1,nullptr,0)!=pdPASS){Serial.println("MM_ERROR download_task");vTaskDelete(nullptr);return;}
  networkConfigured.store(true);
  WiFi.onEvent([](arduino_event_id_t event,arduino_event_info_t info){lastWiFiReason.store(info.wifi_sta_disconnected.reason);Serial.printf("MM_WIFI_DISCONNECTED reason=%u\n",unsigned(info.wifi_sta_disconnected.reason));},ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);WiFi.setSleep(false);
  // Scan once before connecting; disclose only whether the configured SSID is visible.
  int found=WiFi.scanNetworks(),matches=0,best=-127,channel=0,auth=-1;
  for(int i=0;i<found;i++)if(WiFi.SSID(i)==ssid){matches++;if(WiFi.RSSI(i)>best){best=WiFi.RSSI(i);channel=WiFi.channel(i);auth=(int)WiFi.encryptionType(i);}}
  Serial.printf("MM_SCAN {\"networks\":%d,\"configured_ssid_matches\":%d,\"rssi\":%d,\"channel\":%d,\"auth\":%d}\n",found,matches,best,channel,auth);
  WiFi.scanDelete();WiFi.begin(ssid.c_str(),password.c_str());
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
      inFlight=0;lastDownloadAttempt=millis();
      if(result.samples){pending=result;lastSpeechId=result.id;}
      else Serial.printf("MM_AUDIO_RETRY %lu\n",(unsigned long)result.id);
    }
    if(WiFi.status()==WL_CONNECTED) {
      WiFiClient client;HTTPClient http;http.setConnectTimeout(1500);http.setTimeout(1500);
      if(http.begin(client,url+"/device/poll")) {
        http.addHeader("Authorization","Bearer "+token);http.addHeader("Content-Type","application/json");
        String payload="{\"id\":\""+deviceId+"\",\"applied\":\""+String(stateNames[appliedFace.load()])+"\",\"protocol\":2,\"audioId\":"+String(reportedSpeechId.load())+",\"audioStatus\":\""+String(speechStates[speechStatus.load()])+"\"}";
        int code=http.POST(payload);lastHttpCode.store(code);
        if(code==200){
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
      }
    }else if((uint32_t)(millis()-lastRetry)>60000){WiFi.reconnect();lastRetry=millis();}
    if(lastSuccess==0 || (uint32_t)(millis()-lastSuccess)>6000){networkFace.store(OFFLINE);wantedSpeechId.store(0);
      // Retain a verified download until a fresh poll confirms or cancels its job.
    }
    if((uint32_t)(millis()-lastLog)>5000){networkStatus();lastLog=millis();}
    vTaskDelay(pdMS_TO_TICKS(350));
  }
}

void setup() {
  Serial.begin(115200);Serial0.begin(115200);delay(1200);
  if(!face.getBuffer()) {logLine("ERROR: canvas allocation failed");while(true)delay(1000);}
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
  diagnosticQueue=xQueueCreate(1,sizeof(int));
  toneQueue=xQueueCreate(1,sizeof(int));speechQueue=xQueueCreate(1,sizeof(SpeechJob));
  if(!toneQueue || xTaskCreatePinnedToCore(audioTask,"minimate-audio",4096,nullptr,4,nullptr,1)!=pdPASS)Serial.println("MM_ERROR audio_task");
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
  int next=audioPlaying.load()?SPEAKING:(manualFace>=0?manualFace:networkFace.load());
  if(next!=int(state)){demo=false;setState(FaceState(next));}
  uint32_t now=millis();
  if((uint32_t)(now-lastFrame)>=100){lastFrame=now;renderFace(now);appliedFace.store(int(state));}
  delay(1);
}

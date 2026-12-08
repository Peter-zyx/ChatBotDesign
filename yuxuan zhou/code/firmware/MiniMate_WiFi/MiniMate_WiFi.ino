#include <Arduino.h>
#include <WiFi.h>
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
// MiniMate Wi-Fi prototype. Audio capture and playback remain on the computer.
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
  logLine("0 idle | 1 curious | 2 listening | 3 thinking | 4 speaking");
  logLine("5 happy | 6 sleep | 7 offline | d demo on/off | p power | ? help");
  logLine("Animations only: listening/speaking are not connected to audio yet.");
}
void handleKey(char c) {
  if(c>='0' && c<='7') { demo=false;setState(FaceState(c-'0')); }
  else if(c=='d'||c=='D') {demo=!demo;stateSince=millis();logLine(demo?"DEMO ON":"DEMO OFF");}
  else if(c=='p'||c=='P') {char s[32];snprintf(s,sizeof(s),"POWER=%02X",readRegister(0x0A));logLine(s);}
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
void helloBoard() {
  Serial.printf("MM_HELLO {\"id\":\"%s\",\"chip\":\"ESP32-S3\",\"firmware\":\"minimate-wifi-v1\"}\n",deviceId.c_str());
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
  if(line=="HELLO"){helloBoard();return;}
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
void networkTask(void*) {
  Preferences p;p.begin("minimate",true);
  bool valid=p.getBool("valid",false);String ssid=p.getString("ssid"),password=p.getString("pass"),url=p.getString("url"),token=p.getString("token");p.end();
  if(!valid || !validLocalServer(url)){Serial.println("MM_NEEDS_CONFIG");vTaskDelete(nullptr);return;}
  WiFi.mode(WIFI_STA);WiFi.setAutoReconnect(true);WiFi.begin(ssid.c_str(),password.c_str());
  uint32_t lastSuccess=0,lastRetry=millis();
  for(;;) {
    if(WiFi.status()==WL_CONNECTED) {
      WiFiClient client;HTTPClient http;http.setConnectTimeout(1500);http.setTimeout(1500);
      if(http.begin(client,url+"/device/poll")) {
        http.addHeader("Authorization","Bearer "+token);http.addHeader("Content-Type","application/json");
        String payload="{\"id\":\""+deviceId+"\",\"applied\":\""+String(stateNames[appliedFace.load()])+"\"}";
        int code=http.POST(payload);
        if(code==200){String next=http.getString();next.trim();for(int i=0;i<8;i++)if(next==stateNames[i]){networkFace.store(i);lastSuccess=millis();break;}}
        http.end();
      }
    }else if((uint32_t)(millis()-lastRetry)>10000){WiFi.reconnect();lastRetry=millis();}
    if(lastSuccess==0 || (uint32_t)(millis()-lastSuccess)>6000)networkFace.store(OFFLINE);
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
  if(xTaskCreatePinnedToCore(networkTask,"minimate-net",8192,nullptr,1,nullptr,0)!=pdPASS)Serial.println("MM_ERROR network_task");
  char s[40];snprintf(s,sizeof(s),"Startup POWER=%02X",readRegister(0x0A));logLine(s);
}
void loop() {
  while(Serial.available()) {
    char c=char(Serial.read());
    if(c=='\n'){processLine(serialLine);serialLine="";}
    else if(c!='\r'){if(serialLine.length()<1024)serialLine+=c;else{serialLine="";Serial.println("MM_ERROR line_too_long");}}
  }
  int next=networkFace.load();
  if(next!=int(state)){demo=false;setState(FaceState(next));}
  uint32_t now=millis();
  if((uint32_t)(now-lastFrame)>=100){lastFrame=now;renderFace(now);appliedFace.store(int(state));}
  delay(1);
}

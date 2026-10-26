from pathlib import Path
import csv, json, sys
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.workbook.properties import CalcProperties
sys.stdout.reconfigure(encoding='utf-8')
OUT=Path(__file__).resolve().parent; path=OUT/'MiniMate_BOM_2026-10-26.xlsx'
owned={}
if path.exists():
    old=load_workbook(path)
    for r in old['BOM'].iter_rows(min_row=2,values_only=True):
        if r[0] and isinstance(r[5],(int,float)):owned[r[0]]=r[5]
def url(asin):return 'https://www.amazon.co.uk/dp/'+asin
# ID, item, option, package, price, ASIN, assembly, delivery, notes
core=[
 ('B01','ESP32-S3 主板','diymore DevKitC-1 N16R8 — Pins are soldered','1块',8.99,'B0CYZVQR27','标题明确：排针已焊','10月27日最快 / 29日标准','只买已焊变体，不买裸WROOM或loose headers。N16R8为16MB Flash/8MB PSRAM型号，收货检测。已有camera S3仍可核查复用，新板不是已确认必换。'),
 ('B02','2.8英寸表情屏','Fasizi ILI9341，240×320，SPI','1块',8.99,'B09Z29CGY1','商品图显示主接口排针已安装；收货核对','10月27日最快 / 29日标准','本周到货优先，替换无明确到货日期的DollaTek款。横屏320×240，不承诺IPS。卖家PCB86×50mm，显示区标注有疑点，按实物测量后CAD。触摸/SD先不用，SPI用3.3V信号。'),
 ('B03','数字麦克风','Youmile INMP441 I2S，含6pin排针/公母线','1套',6.49,'B08218WSXH','需焊排针：主图显示分离排针','10月27日最快 / 29日标准','需要学校工作坊协助，尚未确认且服务费未计；整套不是全免焊。麦克风按3.3V供电。'),
 ('B04','音频功放','AITRIP MAX98357A I2S — Welded pins','5只装，使用1只',11.99,'B0HGB174RB','标题明确Welded pins；收货核实端子','10月27日最快 / 29日标准','因本周到货要求替换£4.38慢到货款，按整包5只计价。不是PAM8403。描述支持MAX98357A标准I2S；喇叭接两个输出端，负端不接地。'),
 ('B05','bot说话用喇叭','sourcing map 3W / 4Ω，预接导线','2只装，使用1只',5.99,'B0D9QWTMVN','带2pin 2.0插头，需匹配功放端子','10月27日最快 / 29日标准','整包价£5.99，不按单只价格少算。约44×31×15mm，线长100mm。功放无匹配插座时需剪接头剥线接螺丝端子，或配转接线。'),
 ('B06','ToF距离传感器','ShillehTek GY-VL53L0XV2 — with Soldering','1块',8.99,'B0GV674P33','描述明确：PRE-SOLDERED HEADERS','10月27日最快 / 29日标准','按3.3V供电的I2C模块。不是带数码管的独立测距仪。标称2m不是所有环境都能达到。'),
 ('B16','头部舵机','Miuzei金属齿轮位置舵机，180°，2 Pack','2只装，先用1只',8.99,'B0C1NCVS6J','成品三芯接头，核实舵盘/中心螺丝','10月28日最快 / 29日标准（此前检查）','头动必需，先左右转头，另一只备用或后续点头。只计一包，不另收备用费用。不是360°连续旋转款。双轴机构未计。'),
]
extras=[
 ('A01','面包板＋三种杜邦线','HUAREW 830/400点面包板；F-F/F-M/M-M各40pin',12.99,'B0B5TCKTQH','未确认借到。套装包含三类信号线，不再另外计面包板/杜邦线。舵机功率回路不用面包板长电源轨。'),
 ('A02','5V 3A电源','Multibao UK插头，5.5×2.1mm DC输出',6.98,'B0BGGV97KT','未确认借到。3A为单轴选型起点，需实测启动和音频并发峰值。不能买同页12V版本。'),
 ('A03','电源端子转接','AXFEE 5.5×2.1mm公母螺丝端子8件装',3.99,'B0DX7DGYKL','未确认借到。与A02配套；标题12V是用途，不是变压器，本项目只接5V。核实极性和电流规格，仍需短电源线及分支连接。'),
 ('A04','USB数据线','UGREEN USB-A to USB-C，1m，支持数据',5.64,'B08XJP9GMP','优先现有线，尚未确认已有；用于下载和ESP32 USB供电，不可只支持充电。'),
]
alts=[
 ('已排除：功放到货太晚','MAX98357A — Welded',4.38,'B0GTCDZM2D','预计11月9–13日，不满足本周到货，不作为当前采购项。'),
 ('已排除：屏幕到货不明确','DollaTek 2.8英寸 ILI9341',7.99,'B082QVKT7M','有货但页面没有配送日期；除非结账明确11月1日前送达，否则不替换主清单。'),
]
wb=Workbook(); summary=wb.active;summary.title='预算与假设'
ws=wb.create_sheet('BOM')
headers=['ID','阶段','器件','必须选的规格/变体','采购包数','已确认可复用包数','需购包数','包装/用量','整包价格 GBP','小计 GBP','Amazon UK直接商品链接','焊接/接线状态','页面配送信息','说明']
ws.append(headers)
for n,r in enumerate(core,2):
    id_,name,spec,pack,price,asin,assembly,delivery,note=r
    if id_ == 'B01':
        note = '暂缓下单：2026-10-26复查，标题N16R8但2025-03-15已验证购买评价报告收到N16无PSRAM；不代表当前批次已证实错误，需先确认版本/旧板复用。' + note
    stage = '暂缓：PSRAM待确认' if id_ == 'B01' else ('先落实焊接' if id_ == 'B03' else '原型采购候选')
    ws.append([id_,stage,name,spec,1,min(1,max(0,owned.get(id_,0))),f'=MAX(0,E{n}-F{n})',pack,price,f'=G{n}*I{n}',url(asin),assembly,delivery,note])
    ws.cell(n,11).hyperlink=url(asin);ws.cell(n,11).style='Hyperlink'
    for col in (5,6,9):ws.cell(n,col).font=Font(color='1763A6')
    for col in (9,10):ws.cell(n,col).number_format='£0.00'
ws.freeze_panes='D2';ws.auto_filter.ref='A1:N8'
dv=DataValidation(type='whole',operator='greaterThanOrEqual',formula1=0);dv.showErrorMessage=True
ws.add_data_validation(dv);dv.add('E2:F8')
ex=wb.create_sheet('配件—先借再买');ex.append(['ID','必需功能','购买候选','整包价格 GBP','Amazon UK直接商品链接','借用状态 / 说明'])
for id_,name,spec,price,asin,note in extras:
    ex.append([id_,name,spec,price,url(asin),note]);ex.cell(ex.max_row,5).hyperlink=url(asin);ex.cell(ex.max_row,5).style='Hyperlink';ex.cell(ex.max_row,4).number_format='£0.00'
alt=wb.create_sheet('备选—不要重复买');alt.append(['替代项','规格','整包价格 GBP','Amazon UK直接商品链接','区别'])
for name,spec,price,asin,note in alts:
    alt.append([name,spec,price,url(asin),note]);alt.cell(alt.max_row,4).hyperlink=url(asin);alt.cell(alt.max_row,4).style='Hyperlink';alt.cell(alt.max_row,3).number_format='£0.00'
later=wb.create_sheet('装配与暂缓采购');later.append(['阶段','项目','预算占位 GBP','获得方式 / 为什么暂不下单'])
for r in [
 ('接线前必须解决','短电源线、舵机分支连接、470–1000µF/≥10V电容',3,'实验室少量领取/购买占位，未确认能获取；非Amazon整包报价。电容不能替代足额电源。接头按实际模块确定，不提前买大套装。'),
 ('首次接线前','麦克风排针焊接及可能的屏幕排针',None,'工作坊协助尚未确认，服务费未知，不假定免费。ESP32/ToF预焊，不代表整套免焊。'),
 ('装配前','外壳、单轴舵机支架/支承、匹配螺丝',10,'学校打印和少量固定件预算占位；按实物尺寸和CAD报价。头部有承重支点和线束松弛量，不能全部压在舵机轴上。'),
 ('先用板载键','独立对话按钮',0,'原型可用板载BOOT键做push-to-talk，需固件配置，上电/复位时勿长按以免进入下载模式。外壳若遮住按键，最终需外置按钮并追加预算。'),
 ('最终装配待补价','独立焊盘洞洞板、母排针、连接件、焊线/热缩管',None,'面包板稳定后按实物布局选型并焊接；预算未确认，不包含在原£13装配预留的保证范围内。'),
 ('可选升级','点头第二轴机构',None,'两只装内第二只可用，但支架、承重、重心/扭矩和电源仍需核算；未计入单轴预算。'),
 ('不买','电池、充电板、行走电机、PCA9685',0,'固定底座、外接电源；一两只舵机直接使用ESP32 PWM。'),
]:later.append(r)
summary.append(['预算项目','GBP / 说明'])
for r in [
 ('版本','2026-10-26 / Amazon UK链接版；页面检查价，未下单'),
 ('先看这里','下单复核：B01主板PSRAM版本反馈冲突暂缓，B03麦克风先落实焊接；核心£60.43保留历史预算，不是整机完整购物清单。详见purchase-check.md。'),
 ('核心7项全部新买，整包计价',60.43),
 ('核心7项随BOM可复用数量更新','=SUM(BOM!J2:J8)'),
 ('核心7项：现有S3确认可复用时','=B4-BOM!I2'),
 ('配件4项全部新买',"=SUM('配件—先借再买'!D2:D5)"),
 ('所有已选Amazon商品：核心＋配件','=B4+B7'),
 ('短电源线/连接/电容预算占位',3),
 ('外壳/单轴机构/固定件预算占位',10),
 ('全新购买＋装配预留（未含运费/焊接服务）','=B8+B9+B10'),
 ('借齐配件的条件预算：核心＋装配预留','=B4+B9+B10'),
 ('旧S3可复用且借齐配件的条件预算','=B6+B9+B10'),
 ('较上一版增加：快速功放£7.61＋屏幕£1',8.61),
 ('运费','未核实最终篮子，免费配送有订单资格和卖家条件；不再统一加£8，也不能保证£0。'),
 ('未包含','焊接服务/工具、最终洞洞板及配套耗材、网络、Supabase/语音/GPT费用、可选双轴机构及外置按钮。'),
 ('为什么之前接近£98','上一版含新主板、新电源、分别买接线装配材料和£8运费占位。本版区分核心/配件/装配，用Amazon整包报价，未把两只装当单只价少算。全部新买仍很难压到£50。'),
 ('ESP32必须焊好','B01标题明确Pins are soldered。不要选unsoldered/loose headers，也不要只买扩展底板。'),
 ('屏幕变化','Fasizi 2.8英寸ILI9341，£8.99，页面10月29日标准到货；不是此前Waveshare屏，原PCB尺寸不适用。'),
 ('供电','台架ESP32走电脑USB，外部5V分支供舵机/功放，信号地共地；外部5V不得并到主板USB 5V轨。正式单电源需要审核克隆板电路；接电前核实极性。'),
 ('独立运行','电脑仅用于开发。正式使用墙插电源＋Wi-Fi＋Supabase云端服务；不依赖电脑常开，云端/API费用另计。'),
 ('兼容性','显示/输入输出音频/I2C/按键/舵机约16路信号预算，需最终板级引脚表和实测；商品页不是接线图。'),
 ('头动','左右转头保留为必需；先慢速小角度校准和限位。录音时暂停动作，日志标记运动，避免污染声音特征。'),
 ('配送','目标2026年11月1日前到货；页面日期受实际收货地址/库存影响，最终以结账为准。慢到货功放已排除；不得为了低价选11月中旬版本。'),
 ('截止时间与PCB','用户要求12月2日前全部完成，内部完成日设12月1日。先面包板验证，再独立焊盘洞洞板＋可靠线束，不把自制PCB作为交付前提；见交付计划表。'),
 ('链接','全部选定购买项均为Amazon UK具体商品页，不是搜索链接。已知报价不代表质量/整机兼容性验收通过。'),
]:summary.append(r)
for n in range(4,15):summary.cell(n,2).number_format='£0.00'
plan=wb.create_sheet('12月2日前交付计划')
plan.append(['时间','必须达到的结果','并行工作 / 决策'])
for r in [
 ('10月26日–11月1日','材料到货；焊好麦克风排针；分别验证屏幕、收音、播放、ToF和舵机','硬件侧测模块并记录引脚；后端侧验证并部署Supabase云端STT→GPT→TTS。焊接协助与小电源线/电容获取必须本周解决。'),
 ('11月2日–8日','电脑关机后机器人本体完成GPT语音问答，表情与左右转头工作；日志开始运行','测量实物，设计支架和外壳。引脚/供电先稳定；无PCB也必须能运行。'),
 ('11月9日–16日','至少连续7×24小时的两类传感器日志；融合逻辑/单传感器基线初步完成','每天检查采集是否断线；预留后续补采。同步做外壳试装、机械限位与线束固定。'),
 ('11月17日–22日','整机入壳、融合对照试验、音频/运动干扰与稳定性测试','固定功能，修问题；不追加唤醒词、双工语音、双轴机构等未完成扩展。'),
 ('11月23日–29日','分析数据，完成各自报告草稿、演示视频和复现说明','包括个人贡献、开源代码归属和限制；补采/重录有余量。'),
 ('11月30日–12月1日','最终验收、备份代码/数据、导出报告与视频','12月1日完成全部交付物，满足12月2日前完成；不把12月2日当最后开发日。'),
 ('PCB建议','本轮默认不做定制PCB','若11月8日前系统稳定且队友愿意承担，可另设计简单模块连接底板；不替代现有可工作版本，不影响数据采集和交付。制板/装配/返修时间与费用另核实。'),
]:plan.append(r)
plan.column_dimensions['A'].width=25;plan.column_dimensions['B'].width=65;plan.column_dimensions['C'].width=105
for sheet in wb:
    sheet.sheet_view.showGridLines=False;sheet.freeze_panes=sheet.freeze_panes or 'A2'
    for c in sheet[1]:c.fill=PatternFill('solid',fgColor='173B4D');c.font=Font(bold=True,color='FFFFFF');c.alignment=Alignment(wrap_text=True,vertical='center')
    sheet.row_dimensions[1].height=34
    for row in sheet.iter_rows(min_row=2):
        for c in row:
            c.alignment=Alignment(vertical='top',wrap_text=True)
            if c.row%2==0:c.fill=PatternFill('solid',fgColor='EFF5F6')
        sheet.row_dimensions[row[0].row].height=78 if sheet==ws else 65
    sheet.sheet_properties.pageSetUpPr.fitToPage=True;sheet.page_setup.orientation='landscape';sheet.page_setup.paperSize=sheet.PAPERSIZE_A3;sheet.page_setup.fitToWidth=1;sheet.page_setup.fitToHeight=0;sheet.print_title_rows='1:1'
for col,width in {'A':8,'B':13,'C':20,'D':43,'E':10,'F':13,'G':10,'H':23,'I':13,'J':13,'K':49,'L':32,'M':29,'N':68}.items():ws.column_dimensions[col].width=width
summary.column_dimensions['A'].width=58;summary.column_dimensions['B'].width=115
for col,width in {'A':9,'B':24,'C':56,'D':16,'E':49,'F':95}.items():ex.column_dimensions[col].width=width
for col,width in {'A':24,'B':48,'C':16,'D':49,'E':95}.items():alt.column_dimensions[col].width=width
for col,width in {'A':22,'B':56,'C':20,'D':110}.items():later.column_dimensions[col].width=width
wb.calculation=CalcProperties(calcId=191029,fullCalcOnLoad=True);wb.save(path)
with (OUT/'MiniMate_BOM_2026-10-26.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w=csv.writer(f);w.writerow(headers)
    for r in ws.iter_rows(min_row=2,values_only=True):
        row=list(r);row[6]=max(0,row[4]-row[5]);row[9]=round(row[6]*row[8],2);w.writerow(row)
check=load_workbook(path)
assert check['BOM'].max_row==8
assert round(sum(r[4] for r in core),2)==60.43
assert round(sum(r[3] for r in extras),2)==29.60
assert all(check['BOM'].cell(n,11).hyperlink.target.startswith('https://www.amazon.co.uk/dp/') for n in range(2,9))
assert 'Pins are soldered' in check['BOM'].cell(2,4).value
print(json.dumps({'file':str(path),'core':60.43,'extras':29.60,'priced_amazon_items':90.03,'assembly_allowance':13,'new_purchase_plus_allowance':103.03,'direct_links':13,'finish_by':'2026-12-01'},ensure_ascii=False))

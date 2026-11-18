import AppKit
import CoreText
import ImageIO
import UniformTypeIdentifiers
let root="/Users/zhouyuxuan/Documents/ChatGPT/IoT/ChatBotDesign/docs/wiring/"
let obj=try! JSONSerialization.jsonObject(with:Data(contentsOf:URL(fileURLWithPath:root+"minimate-wiring-v1.json"))) as! [String:Any]
let w=obj["width"] as! Int,h=obj["height"] as! Int
let ctx=CGContext(data:nil,width:w,height:h,bitsPerComponent:8,bytesPerRow:w*4,space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
ctx.translateBy(x:0,y:CGFloat(h));ctx.scaleBy(x:1,y:-1)
func color(_ s:String)->CGColor {let n=Int(s.dropFirst(),radix:16)!;return CGColor(red:CGFloat((n>>16)&255)/255,green:CGFloat((n>>8)&255)/255,blue:CGFloat(n&255)/255,alpha:1)}
for op in obj["ops"] as! [[String:Any]] {
 func n(_ k:String)->CGFloat {CGFloat((op[k] as! NSNumber).doubleValue)}
 switch op["kind"] as! String {
 case "rect":let p=CGPath(roundedRect:CGRect(x:n("x"),y:n("y"),width:n("w"),height:n("h")),cornerWidth:n("r"),cornerHeight:n("r"),transform:nil);ctx.addPath(p);ctx.setFillColor(color(op["fill"] as! String));ctx.setStrokeColor(color(op["stroke"] as! String));ctx.setLineWidth(1);ctx.drawPath(using:.fillStroke)
 case "line":let pts=op["points"] as! [[NSNumber]];ctx.beginPath();for (i,p) in pts.enumerated(){let pt=CGPoint(x:p[0].doubleValue,y:p[1].doubleValue);if i==0 {ctx.move(to:pt)} else {ctx.addLine(to:pt)}};ctx.setStrokeColor(color(op["color"] as! String));ctx.setLineWidth(n("width"));ctx.strokePath()
 case "circle":ctx.setFillColor(color(op["fill"] as! String));ctx.fillEllipse(in:CGRect(x:n("x")-n("r"),y:n("y")-n("r"),width:2*n("r"),height:2*n("r")))
 case "text":ctx.saveGState();ctx.translateBy(x:n("x"),y:n("y")+n("size"));ctx.scaleBy(x:1,y:-1);ctx.textMatrix = .identity;ctx.textPosition = .zero;let a=NSAttributedString(string:op["text"] as! String,attributes:[NSAttributedString.Key(kCTFontAttributeName as String):CTFontCreateWithName("PingFangSC-Regular" as CFString,n("size"),nil),NSAttributedString.Key(kCTForegroundColorAttributeName as String):color(op["color"] as! String)]);CTLineDraw(CTLineCreateWithAttributedString(a),ctx);ctx.restoreGState()
 default:break
 }
}
let dest=CGImageDestinationCreateWithURL(URL(fileURLWithPath:root+"minimate-wiring-v1.png") as CFURL,UTType.png.identifier as CFString,1,nil)!
CGImageDestinationAddImage(dest,ctx.makeImage()!,nil);CGImageDestinationFinalize(dest)
print(root+"minimate-wiring-v1.png")

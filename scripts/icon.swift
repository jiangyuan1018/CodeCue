import AppKit

let dir=URL(fileURLWithPath:CommandLine.arguments[1])
func color(_ r:CGFloat,_ g:CGFloat,_ b:CGFloat) -> NSColor {
    NSColor(srgbRed:r/255,green:g/255,blue:b/255,alpha:1)
}

// Use a continuous-corner tile, with room for the Finder shadow.
func tile() -> NSBezierPath {
    let path=NSBezierPath()
    let center=CGFloat(512), half=CGFloat(411)
    for i in 0...512 {
        let t=Double(i)*Double.pi/256
        func coordinate(_ x:Double) -> CGFloat { center + half * CGFloat(pow(abs(x),0.42)) * (x<0 ? -1:1) }
        let point=NSPoint(x:coordinate(cos(t)),y:coordinate(sin(t)))
        if i==0 { path.move(to:point) } else { path.line(to:point) }
    }
    path.close()
    return path
}

for base in [16,32,128,256,512] {
    for scale in 1...2 {
        let width=base*scale
        let image=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:width,pixelsHigh:width,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
        let context=NSGraphicsContext(bitmapImageRep:image)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current=context
        context.imageInterpolation = .high
        let factor=CGFloat(width)/1024
        context.cgContext.scaleBy(x:factor,y:factor)
        let shape=tile()
        NSGraphicsContext.saveGraphicsState()
        context.cgContext.setShadow(offset:CGSize(width:0,height:-13*factor),blur:23*factor,
                                    color:NSColor.black.withAlphaComponent(0.28).cgColor)
        NSColor.white.setFill()
        shape.fill()
        NSGraphicsContext.restoreGraphicsState()
        NSGradient(colors:[color(253,253,251),color(235,236,231)])!.draw(in:shape,angle:-90)
        shape.addClip()
        context.cgContext.translateBy(x:512,y:512)
        context.cgContext.rotate(by:-CGFloat.pi*13/180)
        for (x,top,bottom) in [(-11,-2,4),(-4,-10,10),(3,-6,6),(10,-3,2)] {
            let line=NSBezierPath()
            let unit:CGFloat=width<=32 ? 25:23
            line.move(to:NSPoint(x:CGFloat(x)*unit,y:-CGFloat(top)*unit))
            line.line(to:NSPoint(x:CGFloat(x)*unit,y:-CGFloat(bottom)*unit))
            line.lineCapStyle = .round
            line.lineWidth=4.15*unit
            (x==10 ? color(250,88,45):color(33,35,32)).setStroke()
            line.stroke()
        }
        NSGraphicsContext.restoreGraphicsState()
        let suffix=scale==1 ? "" : "@2x"
        let url=dir.appendingPathComponent("icon_\(base)x\(base)\(suffix).png")
        try image.representation(using:.png,properties:[:])!.write(to:url)
    }
}

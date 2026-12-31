import SwiftUI

extension Color {
    init(_ hex: UInt) {
        self.init(.sRGB, red: Double((hex >> 16) & 255) / 255,
                  green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
    }
    static let ink = Color(0x212320)
    static let quiet = Color(0x656a63)
    static let rule = Color(0xe4e5e0)
    static let danger = Color(0xc13a22)
}

// The same four strokes as the workspace wordmark. macOS colors the template in the menu bar.
func cueMark(template: Bool = false) -> NSImage {
    let side: CGFloat = template ? 18 : 28
    let icon = NSImage(size: NSSize(width: side, height: side), flipped: true) { _ in
        let scale = side / 30
        func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
            let angle = CGFloat.pi * 13 / 180
            return NSPoint(x: (15 + x * cos(angle) - y * sin(angle)) * scale,
                           y: (15 + x * sin(angle) + y * cos(angle)) * scale)
        }
        for (x, top, bottom) in [(-11, -2, 4), (-4, -10, 10), (3, -6, 6), (10, -3, 2)] {
            let bar = NSBezierPath()
            bar.move(to: point(CGFloat(x), CGFloat(top)))
            bar.line(to: point(CGFloat(x), CGFloat(bottom)))
            bar.lineCapStyle = .round
            bar.lineWidth = 3.9 * scale
            (template ? NSColor.black : NSColor(x == 10 ? Color(0xfa582d) : .ink)).setStroke()
            bar.stroke()
        }
        return true
    }
    icon.isTemplate = template
    icon.accessibilityDescription = "CodeCue"
    return icon
}

struct Badge: View {
    let agent: CLIProgram

    var body: some View {
        Canvas { ctx, _ in
            switch agent.id {
            case "codex":
                ctx.fill(Path(roundedRect: CGRect(x:1, y:2, width:26, height:24), cornerRadius:7), with:.color(.ink))
                var prompt = Path()
                prompt.addLines([.init(x:7,y:9), .init(x:12,y:14), .init(x:7,y:19)])
                prompt.move(to: .init(x:15,y:18))
                prompt.addLine(to: .init(x:21,y:18))
                ctx.stroke(prompt, with: .color(.white), style: StrokeStyle(lineWidth: 2.25, lineCap: .round, lineJoin: .round))
            case "claude":
                ctx.translateBy(x: 14, y: 14)
                ctx.rotate(by: .degrees(8))
                for i in 0..<13 {
                    var ray = Path()
                    ray.move(to: .zero)
                    ray.addLine(to: .init(x: 0, y: i % 3 == 0 ? -11.5 : -12.5))
                    ctx.stroke(ray, with: .color(Color(0xd46b47)), style: StrokeStyle(lineWidth: 3.1, lineCap: .round))
                    ctx.rotate(by: .degrees(360.0 / 13))
                }
            default:
                let color: Color
                switch agent.id {
                case "kimi":color=Color(0x285eef)
                case "doubao":color=Color(0x7459ce)
                case "dsh":color=Color(0x4079e9)
                case "trae":color=Color(0x147c58)
                default:color=Color.ink
                }
                ctx.fill(Path(roundedRect:CGRect(x:1,y:2,width:26,height:24),cornerRadius:7),with:.color(color))
                let glyph=Text(String(agent.title.prefix(1))).font(.system(size:15,weight:.semibold)).foregroundColor(.white)
                ctx.draw(glyph,at:CGPoint(x:14,y:14))
            }
        }
        .frame(width: 28, height: 28)
        .accessibilityHidden(true)
    }
}

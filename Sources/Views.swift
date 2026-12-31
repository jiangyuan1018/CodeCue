import SwiftUI

struct InlineAction: ButtonStyle {
    var tone: Color = .ink

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(tone)
            .padding(.horizontal, 10).frame(height: 28)
            .background(configuration.isPressed ? tone.opacity(0.09) : Color.white,
                        in: RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.rule))
            .contentShape(Rectangle())
    }
}

#if canImport(SwiftUI)
  import SwiftUI
  #if canImport(UIKit)
    import UIKit
  #elseif canImport(AppKit)
    import AppKit
  #endif

  extension ColorToken {
    /// The token as a colour that follows the system's light or dark appearance.
    public var color: Color {
      let light = light, dark = dark
      #if canImport(UIKit)
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: dark) : UIColor(rgb: light) })
      #else
        return Color(nsColor: NSColor(name: nil) { appearance in
          appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(rgb: dark) : NSColor(rgb: light)
        })
      #endif
    }
  }

  #if canImport(UIKit)
    extension UIColor {
      fileprivate convenience init(rgb: UInt32) {
        self.init(
          red: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255,
          blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
      }
    }
  #elseif canImport(AppKit)
    extension NSColor {
      fileprivate convenience init(rgb: UInt32) {
        self.init(
          srgbRed: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255,
          blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
      }
    }
  #endif

  /// The design system's colours, spacing and type, from the tokens. Type uses the system's text
  /// styles, so it scales with the person's text size.
  enum Atlas {
    static let background = AtlasTokens.colorBackground.color
    static let surface = AtlasTokens.colorSurface.color
    static let border = AtlasTokens.colorBorder.color
    static let borderStrong = AtlasTokens.colorBorderStrong.color
    static let text = AtlasTokens.colorText.color
    static let muted = AtlasTokens.colorTextMuted.color
    static let accent = AtlasTokens.colorAccent.color
    static let onAccent = AtlasTokens.colorOnAccent.color
    static let critical = AtlasTokens.colorCritical.color

    static let space1 = CGFloat(AtlasTokens.space1)
    static let space2 = CGFloat(AtlasTokens.space2)
    static let space3 = CGFloat(AtlasTokens.space3)
    static let space4 = CGFloat(AtlasTokens.space4)
    static let space5 = CGFloat(AtlasTokens.space5)
    static let space6 = CGFloat(AtlasTokens.space6)
    static let radius = CGFloat(AtlasTokens.radiusMd)
    static let radiusLarge = CGFloat(AtlasTokens.radiusLg)
    static let borderWidth = CGFloat(AtlasTokens.borderWidth)
    static let controlHeight = CGFloat(AtlasTokens.controlHeight)

    static let title = Font.title2.weight(.semibold)
    static let label = Font.body.weight(.medium)
    static let body = Font.body
    static let small = Font.subheadline

    /// The tone's colours: a subtle background and a strong foreground.
    static func tone(_ tone: NoticeProps.Tone) -> (background: Color, foreground: Color, symbol: String) {
      switch tone {
      case .info: (AtlasTokens.colorInfoSubtle.color, AtlasTokens.colorInfo.color, "info.circle.fill")
      case .success: (AtlasTokens.colorSuccessSubtle.color, AtlasTokens.colorSuccess.color, "checkmark.circle.fill")
      case .warning: (AtlasTokens.colorWarningSubtle.color, AtlasTokens.colorWarning.color, "exclamationmark.triangle.fill")
      case .critical: (AtlasTokens.colorCriticalSubtle.color, AtlasTokens.colorCritical.color, "exclamationmark.octagon.fill")
      }
    }
  }

  /// A step's heading: large, and a heading for VoiceOver, so its rotor finds it.
  struct StepHeading: View {
    let text: String

    var body: some View {
      Text(text).font(Atlas.title).foregroundStyle(Atlas.text).accessibilityAddTraits(.isHeader)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
#endif

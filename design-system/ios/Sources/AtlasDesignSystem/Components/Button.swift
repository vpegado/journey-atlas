#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore
  import JourneyAtlasRenderer

  /// Button 1: fires one journey action. Left out when the engine does not offer it.
  struct AtlasButton: View {
    let props: ButtonProps
    let context: RenderContext

    var body: some View {
      if context.offers(props.action) {
        ActionButton(label: props.label, variant: props.variant ?? .secondary) { context.fire(props.action) }
      }
    }
  }

  /// The design system's button, for Button and for a component's own submit. Secondary unless a
  /// journey says otherwise, as on the web.
  struct ActionButton: View {
    let label: String
    let variant: ButtonProps.Variant
    let action: () -> Void

    var body: some View {
      Button(action: action) { Text(label).frame(maxWidth: .infinity) }
        .buttonStyle(AtlasButtonStyle(variant: variant))
    }
  }

  struct AtlasButtonStyle: ButtonStyle {
    let variant: ButtonProps.Variant

    func makeBody(configuration: Configuration) -> some View {
      Styled(configuration: configuration, variant: variant)
    }

    private struct Styled: View {
      let configuration: ButtonStyleConfiguration
      let variant: ButtonProps.Variant
      @Environment(\.isEnabled) private var isEnabled

      var body: some View {
        let (background, foreground, border) = colors
        configuration.label
          .font(Atlas.label)
          .multilineTextAlignment(.center)
          .padding(.horizontal, Atlas.space4)
          .padding(.vertical, Atlas.space2)
          .frame(minHeight: Atlas.controlHeight)
          .foregroundStyle(foreground)
          .background(background, in: RoundedRectangle(cornerRadius: Atlas.radius))
          .overlay(RoundedRectangle(cornerRadius: Atlas.radius).strokeBorder(border, lineWidth: Atlas.borderWidth))
          .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.45)
          .contentShape(RoundedRectangle(cornerRadius: Atlas.radius))
      }

      private var colors: (Color, Color, Color) {
        switch variant {
        case .primary: (Atlas.accent, Atlas.onAccent, Atlas.accent)
        case .secondary: (Atlas.background, Atlas.accent, Atlas.borderStrong)
        case .danger: (Atlas.critical, AtlasTokens.colorBackground.color, Atlas.critical)
        }
      }
    }
  }
#endif

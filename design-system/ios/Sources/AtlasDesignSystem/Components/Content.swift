#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore
  import JourneyAtlasRenderer
  #if canImport(CoreImage)
    import CoreImage
    import CoreImage.CIFilterBuiltins
  #endif

  /// Notice 1: a message with a tone, inline or as a whole step, with an optional action.
  struct AtlasNotice: View {
    let props: NoticeProps
    let context: RenderContext

    var body: some View {
      let tone = Atlas.tone(props.tone)
      VStack(alignment: .leading, spacing: Atlas.space3) {
        Label {
          Text(props.message).font(Atlas.body).foregroundStyle(Atlas.text)
            .fixedSize(horizontal: false, vertical: true)
        } icon: {
          Image(systemName: tone.symbol).foregroundStyle(tone.foreground)
        }
        context.render(prop: "action")
      }
      .padding(Atlas.space4)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(tone.background, in: RoundedRectangle(cornerRadius: Atlas.radius))
      .overlay(alignment: .leading) {
        UnevenRoundedRectangle(topLeadingRadius: Atlas.radius, bottomLeadingRadius: Atlas.radius)
          .fill(tone.foreground).frame(width: 4)
      }
      .accessibilityElement(children: .contain)
    }
  }

  /// QrCode 1: a QR code for another device to scan. Its value is a context path, so the code
  /// changes when a waiting step is updated in place.
  struct AtlasQrCode: View {
    let props: QrCodeProps
    let context: RenderContext

    var body: some View {
      let value = context.value(at: props.value)?.string ?? ""
      Group {
        if let image = QrImage.make(value) {
          Image(decorative: image, scale: 1).interpolation(.none).resizable().scaledToFit()
        } else {
          Color.clear
        }
      }
      .frame(width: 220, height: 220)
      .padding(Atlas.space3)
      .background(Color.white, in: RoundedRectangle(cornerRadius: Atlas.radius))
      .overlay(RoundedRectangle(cornerRadius: Atlas.radius).strokeBorder(Atlas.border, lineWidth: Atlas.borderWidth))
      .frame(maxWidth: .infinity)
      .accessibilityElement()
      .accessibilityLabel(props.label)
      .accessibilityAddTraits(.isImage)
    }
  }

  /// Draws a QR code with Core Image's generator.
  enum QrImage {
    static func make(_ value: String) -> CGImage? {
      #if canImport(CoreImage)
        guard !value.isEmpty else { return nil }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(value.utf8)
        filter.correctionLevel = "M"
        // Scaled here, ten pixels a module, so the code stays sharp however large it is drawn.
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)) else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
      #else
        return nil
      #endif
    }
  }

  /// SummaryList 2: label and value pairs, each a SummaryItem, as one bordered group.
  struct AtlasSummaryList: View {
    let props: SummaryListProps
    let context: RenderContext

    var body: some View {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(context.node.children.enumerated()), id: \.offset) { index, child in
          if index > 0 { Divider().overlay(Atlas.border) }
          context.render(child)
        }
      }
      .padding(.horizontal, Atlas.space4)
      .background(Atlas.surface, in: RoundedRectangle(cornerRadius: Atlas.radiusLarge))
      .overlay(RoundedRectangle(cornerRadius: Atlas.radiusLarge).strokeBorder(Atlas.border, lineWidth: Atlas.borderWidth))
    }
  }

  /// SummaryItem 1: one label and its value from the context, formatted for the step's language.
  struct AtlasSummaryItem: View {
    let props: SummaryItemProps
    let context: RenderContext

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
      let format = props.format.flatMap { ValueFormat(rawValue: $0.rawValue) } ?? .text
      let value = context.formatted(props.value, as: format, currency: props.currency)
      // Label and value side by side, or stacked at accessibility text sizes. The same views in
      // either layout, so they keep their identity as the text size changes.
      let stacked = typeSize.isAccessibilitySize
      let layout = stacked
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: Atlas.space1))
        : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: Atlas.space4))
      layout {
        Text(props.label).font(Atlas.body).foregroundStyle(Atlas.muted)
        if !stacked { Spacer(minLength: Atlas.space4) }
        Text(value).font(Atlas.label).foregroundStyle(Atlas.text).multilineTextAlignment(stacked ? .leading : .trailing)
        action
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.vertical, Atlas.space3)
      .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var action: some View {
      if let action = props.action?.props, context.offers(action.action) {
        Button(action.label) { context.fire(action.action) }
          .font(Atlas.label).foregroundStyle(Atlas.accent)
      }
    }
  }
#endif

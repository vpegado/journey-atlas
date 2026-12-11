#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore
  import JourneyAtlasRenderer

  /// Set by a Form whose submit found a required field empty, so its fields say so.
  private struct ShowMissingKey: EnvironmentKey {
    static let defaultValue = false
  }

  extension EnvironmentValues {
    var atlasShowMissing: Bool {
      get { self[ShowMissingKey.self] }
      set { self[ShowMissingKey.self] = newValue }
    }
  }

  /// Whether a field's value counts as not filled in.
  func isEmpty(_ value: JSONValue?) -> Bool {
    switch value {
    case nil, .null?: true
    case .string(let s)?: s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    case .array(let a)?: a.isEmpty
    default: false
    }
  }

  /// A field's label, its control, and its error: the engine's after a refused event, or the
  /// design system's own when a form's submit found it empty.
  struct FieldFrame<Content: View>: View {
    let label: String?
    let required: Bool
    let error: String?
    let language: String
    @ViewBuilder let content: Content

    var body: some View {
      VStack(alignment: .leading, spacing: Atlas.space1) {
        if let label {
          HStack(spacing: 2) {
            Text(label).font(Atlas.label).foregroundStyle(Atlas.text)
            if required { Text("*").foregroundStyle(Atlas.critical).accessibilityHidden(true) }
          }
          .accessibilityHidden(true)
        }
        content
        if let error {
          Label(error, systemImage: "exclamationmark.circle.fill")
            .font(Atlas.small).foregroundStyle(Atlas.critical)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  extension View {
    /// The look of a text input: a bordered box at the control height, red when invalid.
    func atlasInput(invalid: Bool) -> some View {
      self
        .padding(.horizontal, Atlas.space3)
        .frame(minHeight: Atlas.controlHeight)
        .background(Atlas.background, in: RoundedRectangle(cornerRadius: Atlas.radius))
        .overlay(
          RoundedRectangle(cornerRadius: Atlas.radius)
            .strokeBorder(invalid ? Atlas.critical : Atlas.borderStrong, lineWidth: Atlas.borderWidth))
    }

    /// What VoiceOver reads for a field: its label, that it is required, and its error.
    func fieldAccessibility(label: String?, required: Bool, error: String?, language: String) -> some View {
      let parts = [label, required ? AtlasWords.text(.requiredMark, language) : nil].compactMap { $0 }
      return self
        .accessibilityLabel(parts.joined(separator: ", "))
        .accessibilityHint(error ?? "")
    }
  }

  /// A field's error: the engine's, or the design system's own once a submit found it empty.
  @MainActor
  func fieldError(_ context: RenderContext, bind: String, required: Bool, showMissing: Bool) -> String? {
    if let error = context.error(bind) { return error }
    if showMissing && required && isEmpty(context.binding(bind).wrappedValue) {
      return AtlasWords.text(.required, context.language)
    }
    return nil
  }
#endif

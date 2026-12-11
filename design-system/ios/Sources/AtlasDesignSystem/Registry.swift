#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasRenderer

  extension ComponentRegistry {
    /// Every component of this design system, for the journey view.
    ///
    /// ```swift
    /// let renderer = JourneyRenderer(engine: engineURL, registry: .atlas)
    /// ```
    @MainActor public static var atlas: ComponentRegistry {
      var r = ComponentRegistry()
      r.add(ButtonProps.self) { AtlasButton(props: $0, context: $1) }
      r.add(ConfirmationProps.self) { AtlasConfirmation(props: $0, context: $1) }
      r.add(DateFieldProps.self) { AtlasDateField(props: $0, context: $1) }
      r.add(FormProps.self) { AtlasForm(props: $0, context: $1) }
      r.add(LineItemsProps.self) { AtlasLineItems(props: $0, context: $1) }
      r.add(MoneyFieldProps.self) { AtlasMoneyField(props: $0, context: $1) }
      r.add(NoticeProps.self) { AtlasNotice(props: $0, context: $1) }
      r.add(QrCodeProps.self) { AtlasQrCode(props: $0, context: $1) }
      r.add(ReviewAndConfirmProps.self) { AtlasReviewAndConfirm(props: $0, context: $1) }
      r.add(SummaryItemProps.self) { AtlasSummaryItem(props: $0, context: $1) }
      r.add(SummaryListProps.self) { AtlasSummaryList(props: $0, context: $1) }
      r.add(TextFieldProps.self) { AtlasTextField(props: $0, context: $1) }
      r.add(WaitingProps.self) { AtlasWaiting(props: $0, context: $1) }
      return r
    }

    private mutating func add<P: ComponentProps, V: View>(
      _ props: P.Type, view: @escaping @MainActor @Sendable (P, RenderContext) -> V
    ) {
      register(P.component, major: P.major, props: P.self, view: view)
    }
  }
#endif

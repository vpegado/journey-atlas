#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore
  import JourneyAtlasRenderer
  #if canImport(Accessibility)
    import Accessibility
  #endif

  /// Form 3: a step that collects input. Its submit checks the required fields first, then sends
  /// every field under it as the event's values, by `bind`. Its other action sends none.
  struct AtlasForm: View {
    let props: FormProps
    let context: RenderContext
    @State private var showMissing = false

    var body: some View {
      VStack(alignment: .leading, spacing: Atlas.space5) {
        VStack(alignment: .leading, spacing: Atlas.space2) {
          StepHeading(text: props.title)
          if let description = props.description { Text(description).font(Atlas.body).foregroundStyle(Atlas.muted) }
        }
        VStack(alignment: .leading, spacing: Atlas.space4) { context.children }
          .environment(\.atlasShowMissing, showMissing)
        VStack(spacing: Atlas.space3) {
          let submit = props.submit.props
          if context.offers(submit.action) {
            ActionButton(label: submit.label, variant: submit.variant ?? .secondary) { send(submit.action) }
          }
          context.render(prop: "secondaryAction")
        }
      }
    }

    private var missing: [String] {
      context.node.allNodes
        .filter { $0.props["required"]?.bool == true }
        .compactMap { $0.props["bind"]?.string }
        .filter { isEmpty(context.binding($0).wrappedValue) }
    }

    private func send(_ action: String) {
      if missing.isEmpty {
        showMissing = false
        context.fire(action, values: context.values)
      } else {
        showMissing = true
        #if canImport(Accessibility)
          AccessibilityNotification.Announcement(AtlasWords.text(.required, context.language)).post()
        #endif
      }
    }
  }

  /// ReviewAndConfirm 2: a summary to check, the committing action, and a way back.
  struct AtlasReviewAndConfirm: View {
    let props: ReviewAndConfirmProps
    let context: RenderContext

    var body: some View {
      VStack(alignment: .leading, spacing: Atlas.space5) {
        VStack(alignment: .leading, spacing: Atlas.space2) {
          StepHeading(text: props.title)
          if let description = props.description { Text(description).font(Atlas.body).foregroundStyle(Atlas.muted) }
        }
        context.children
        VStack(spacing: Atlas.space3) {
          context.render(prop: "primaryAction")
          context.render(prop: "secondaryAction")
        }
      }
    }
  }

  /// Confirmation 1: the end of a journey that succeeded. Its message reads as the heading.
  struct AtlasConfirmation: View {
    let props: ConfirmationProps
    let context: RenderContext

    var body: some View {
      VStack(spacing: Atlas.space5) {
        Image(systemName: "checkmark.circle.fill")
          .font(.system(size: 56))
          .foregroundStyle(AtlasTokens.colorSuccess.color)
          .accessibilityHidden(true)
        StepHeading(text: props.message).multilineTextAlignment(.center)
        context.render(prop: "action")
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, Atlas.space6)
    }
  }

  /// Waiting 1: waits for something outside the journey. While it is on screen and the app is
  /// active, it fires its action on its own every `interval` seconds; an answer with the same step
  /// updates it in place, so the timer and focus stay and the new message is announced.
  struct AtlasWaiting: View {
    let props: WaitingProps
    let context: RenderContext
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
      VStack(alignment: .leading, spacing: Atlas.space5) {
        StepHeading(text: props.title)
        // At the largest text sizes the spinner goes above the message, which keeps the full width.
        let status = typeSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: Atlas.space3))
          : AnyLayout(HStackLayout(spacing: Atlas.space3))
        status {
          ProgressView().accessibilityHidden(true)
          Text(props.message).font(Atlas.body).foregroundStyle(Atlas.text)
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        VStack(alignment: .leading, spacing: Atlas.space4) { context.children }
        context.render(prop: "cancel")
      }
      .task(id: Timer(action: props.action, interval: props.interval, active: scenePhase == .active)) {
        guard scenePhase == .active else { return }
        let seconds = props.interval.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 2
        while !Task.isCancelled {
          try? await Task.sleep(for: .seconds(seconds))
          if Task.isCancelled { return }
          context.fire(props.action, auto: true)
        }
      }
      .onChange(of: props.message) { _, message in
        #if canImport(Accessibility)
          AccessibilityNotification.Announcement(message).post()
        #endif
      }
    }

    private struct Timer: Hashable {
      let action: String
      let interval: Double?
      let active: Bool
    }
  }
#endif

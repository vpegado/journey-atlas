#if canImport(SwiftUI)
  import SwiftUI
  import JourneyAtlasCore
  import JourneyAtlasRenderer

  /// TextField 2: a single line of text, with the keyboard its input type asks for.
  struct AtlasTextField: View {
    let props: TextFieldProps
    let context: RenderContext
    @Environment(\.atlasShowMissing) private var showMissing

    var body: some View {
      let binding = context.binding(props.bind)
      let text = Binding<String>(
        get: { binding.wrappedValue?.string ?? "" },
        set: { binding.wrappedValue = .string(Self.oneLine($0)) })
      let required = props.required ?? false
      let error = fieldError(context, bind: props.bind, required: required, showMissing: showMissing)
      FieldFrame(label: props.label, required: required, error: error, language: context.language) {
        if let hint = props.hint { Text(hint).font(Atlas.small).foregroundStyle(Atlas.muted) }
        // Wraps onto more lines rather than clipping at large text sizes; Return adds no line.
        TextField("", text: text, axis: .vertical)
          .textFieldStyle(.plain)
          .keyboard(props.inputType ?? .text)
          .atlasInput(invalid: error != nil)
          .fieldAccessibility(label: props.label, required: required, error: error, language: context.language)
      }
    }

    /// What a person typed, on one line: a field that wraps would otherwise take Return as a new line.
    static func oneLine(_ text: String) -> String {
      text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).joined(separator: " ")
    }
  }

  extension View {
    @ViewBuilder fileprivate func keyboard(_ type: TextFieldProps.InputType) -> some View {
      #if os(iOS)
        switch type {
        case .text: self
        case .email: self.keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
        case .tel: self.keyboardType(.phonePad).textContentType(.telephoneNumber)
        case .url: self.keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        }
      #else
        self
      #endif
    }
  }

  /// MoneyField 1: an amount in a fixed currency. The value is a number; text that is not an
  /// amount is kept as typed, so the engine says what is wrong with it.
  struct AtlasMoneyField: View {
    let props: MoneyFieldProps
    let context: RenderContext
    @Environment(\.atlasShowMissing) private var showMissing
    @State private var text: String?

    var body: some View {
      let binding = context.binding(props.bind)
      let shown = Binding<String>(
        get: { text ?? binding.wrappedValue.map(Self.text) ?? "" },
        set: { typed in
          text = typed
          let trimmed = typed.trimmingCharacters(in: .whitespacesAndNewlines)
          binding.wrappedValue = trimmed.isEmpty ? .null : AtlasWords.amount(trimmed).map(JSONValue.number) ?? .string(typed)
        })
      let required = props.required ?? false
      let invalid = (text.map { !$0.trimmingCharacters(in: .whitespaces).isEmpty && AtlasWords.amount($0) == nil } ?? false) && showMissing
      let error = invalid
        ? AtlasWords.text(.invalidAmount, context.language)
        : fieldError(context, bind: props.bind, required: required, showMissing: showMissing)
      FieldFrame(label: props.label, required: required, error: error, language: context.language) {
        HStack(spacing: Atlas.space2) {
          TextField("", text: shown)
            .textFieldStyle(.plain)
            #if os(iOS)
              .keyboardType(.decimalPad)
            #endif
          Text(props.currency).font(Atlas.body).foregroundStyle(Atlas.muted).accessibilityHidden(true)
        }
        .atlasInput(invalid: error != nil)
        .fieldAccessibility(label: "\(props.label) (\(props.currency))", required: required, error: error, language: context.language)
      }
    }

    private static func text(_ value: JSONValue) -> String {
      switch value {
      case .number(let n): n.rounded() == n ? String(Int(n)) : String(n)
      case .string(let s): s
      default: ""
      }
    }
  }

  /// DateField 2: a calendar date with the system's picker, sent as YYYY-MM-DD. Until one is
  /// chosen, it offers to choose one, so no date is sent that the person did not pick.
  struct AtlasDateField: View {
    let props: DateFieldProps
    let context: RenderContext
    @Environment(\.atlasShowMissing) private var showMissing

    var body: some View {
      let binding = context.binding(props.bind)
      let required = props.required ?? false
      let error = fieldError(context, bind: props.bind, required: required, showMissing: showMissing)
      let language = context.language
      FieldFrame(label: props.label, required: required, error: error, language: language) {
        if let date = binding.wrappedValue?.string.flatMap(Self.date) {
          HStack {
            DatePicker(
              "", selection: Binding(get: { date }, set: { binding.wrappedValue = .string(Self.string($0)) }),
              displayedComponents: .date
            )
            .labelsHidden()
            .environment(\.locale, Locale(identifier: language))
            .fieldAccessibility(label: props.label, required: required, error: error, language: language)
            Spacer()
            if !required {
              Button(AtlasWords.text(.clearDate, language)) { binding.wrappedValue = .null }
                .font(Atlas.label).foregroundStyle(Atlas.accent)
            }
          }
        } else {
          Button {
            binding.wrappedValue = .string(Self.string(Date()))
          } label: {
            Label(AtlasWords.text(.chooseDate, language), systemImage: "calendar")
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          .buttonStyle(.plain)
          .foregroundStyle(Atlas.accent)
          .atlasInput(invalid: error != nil)
          .fieldAccessibility(label: props.label, required: required, error: error, language: language)
        }
      }
    }

    private static let calendar = Calendar(identifier: .gregorian)

    static func date(_ text: String) -> Date? {
      let parts = text.split(separator: "-").compactMap { Int($0) }
      guard parts.count == 3 else { return nil }
      return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    static func string(_ date: Date) -> String {
      let c = calendar.dateComponents([.year, .month, .day], from: date)
      return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
  }

  /// LineItems 1: lines of a description and an amount. Fully empty rows are left out of the
  /// value; a started row is sent as it is, so the engine says what it is missing.
  struct AtlasLineItems: View {
    let props: LineItemsProps
    let context: RenderContext
    @Environment(\.atlasShowMissing) private var showMissing
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var rows: [Row]?

    struct Row: Identifiable, Equatable {
      let id = UUID()
      var description = ""
      var amount = ""
    }

    var body: some View {
      let language = context.language
      let current = rows ?? initialRows
      let required = props.required ?? false
      let error = fieldError(context, bind: props.bind, required: required, showMissing: showMissing)
      FieldFrame(label: props.label, required: required, error: error, language: language) {
        VStack(alignment: .leading, spacing: Atlas.space3) {
          ForEach(Array(current.enumerated()), id: \.element.id) { index, row in
            line(index: index, row: row, rows: current, language: language)
          }
          Button {
            update(current + [Row()])
          } label: {
            Label(props.addLabel ?? AtlasWords.text(.addLine, language), systemImage: "plus")
          }
          .font(Atlas.label).foregroundStyle(Atlas.accent)
        }
      }
    }

    private func line(index: Int, row: Row, rows: [Row], language: String) -> some View {
      let descriptionLabel = props.descriptionLabel ?? AtlasWords.text(.description, language)
      let amountLabel = props.amountLabel ?? AtlasWords.text(.amount, language)
      let removeLabel = props.removeLabel ?? AtlasWords.text(.remove, language)
      // A line's fields side by side, or one under the other at accessibility text sizes, where
      // side by side they would be too narrow to read.
      let stacked = typeSize.isAccessibilitySize
      let layout = stacked
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: Atlas.space2))
        : AnyLayout(HStackLayout(alignment: .bottom, spacing: Atlas.space2))
      // The column labels are visible text, so VoiceOver can reach them too.
      return layout {
        VStack(alignment: .leading, spacing: Atlas.space1) {
          Text(descriptionLabel).font(Atlas.small).foregroundStyle(Atlas.muted)
          TextField("", text: field(rows, index, \.description), axis: .vertical)
            .textFieldStyle(.plain).atlasInput(invalid: false)
            .lineAccessibility(label: descriptionLabel, line: index + 1, language: language)
        }
        VStack(alignment: .leading, spacing: Atlas.space1) {
          let column = props.currency.map { "\(amountLabel) (\($0))" } ?? amountLabel
          Text(column).font(Atlas.small).foregroundStyle(Atlas.muted)
          TextField("", text: field(rows, index, \.amount), axis: .vertical)
            .textFieldStyle(.plain).atlasInput(invalid: false)
            #if os(iOS)
              .keyboardType(.decimalPad)
            #endif
            .lineAccessibility(label: column, line: index + 1, language: language)
        }
        .frame(maxWidth: stacked ? .infinity : 140)
        Button {
          var next = rows
          next.remove(at: index)
          update(next.isEmpty ? [Row()] : next)
        } label: {
          Image(systemName: "minus.circle").frame(minWidth: Atlas.controlHeight, minHeight: Atlas.controlHeight)
        }
        .foregroundStyle(Atlas.critical)
        .accessibilityLabel("\(removeLabel), \(index + 1)")
      }
    }

    private func field(_ rows: [Row], _ index: Int, _ key: WritableKeyPath<Row, String>) -> Binding<String> {
      Binding(
        get: { rows.indices.contains(index) ? rows[index][keyPath: key] : "" },
        set: { text in
          var next = rows
          guard next.indices.contains(index) else { return }
          next[index][keyPath: key] = AtlasTextField.oneLine(text)
          update(next)
        })
    }

    private var initialRows: [Row] {
      let lines = context.binding(props.bind).wrappedValue?.array ?? []
      let rows = lines.map { line in
        Row(
          description: line.value(at: "description")?.string ?? "",
          amount: line.value(at: "amount")?.number.map { $0.rounded() == $0 ? String(Int($0)) : String($0) } ?? "")
      }
      return rows.isEmpty ? [Row()] : rows
    }

    private func update(_ next: [Row]) {
      rows = next
      let lines: [JSONValue] = next.compactMap { row in
        let description = row.description.trimmingCharacters(in: .whitespacesAndNewlines)
        let amount = row.amount.trimmingCharacters(in: .whitespacesAndNewlines)
        if description.isEmpty && amount.isEmpty { return nil }
        return .object([
          "description": .string(description),
          "amount": amount.isEmpty ? .null : AtlasWords.amount(amount).map(JSONValue.number) ?? .string(amount),
        ])
      }
      context.binding(props.bind).wrappedValue = .array(lines)
    }
  }
  extension View {
    /// A line's field is named as its column label reads on screen, and says which line it is in
    /// its hint, so VoiceOver tells lines apart.
    func lineAccessibility(label: String, line: Int, language: String) -> some View {
      self.accessibilityLabel(label).accessibilityHint(AtlasWords.text(.line, language).replacingOccurrences(of: "{n}", with: "\(line)"))
    }
  }
#endif

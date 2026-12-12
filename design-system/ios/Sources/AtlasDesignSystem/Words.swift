import Foundation

/// The design system's own words, in the step's language, for what a journey's copy does not
/// give: a field's error before the engine sees it, and labels a component falls back on.
public enum AtlasWords {
  public enum Key: String, Sendable, CaseIterable {
    case required, invalidAmount, chooseDate, clearDate, description, amount, addLine, remove, requiredMark, line
  }

  static let texts: [String: [Key: String]] = [
    "en": [
      .required: "Fill in this field.", .invalidAmount: "Enter an amount, such as 1 250.50.",
      .chooseDate: "Choose a date", .clearDate: "Clear", .description: "Description", .amount: "Amount",
      .addLine: "Add line", .remove: "Remove", .requiredMark: "required", .line: "Line {n}",
    ],
    "sv": [
      .required: "Fyll i det här fältet.", .invalidAmount: "Ange ett belopp, till exempel 1 250,50.",
      .chooseDate: "Välj datum", .clearDate: "Rensa", .description: "Beskrivning", .amount: "Belopp",
      .addLine: "Lägg till rad", .remove: "Ta bort", .requiredMark: "obligatoriskt", .line: "Rad {n}",
    ],
  ]

  /// The text for a key in a language such as `sv-SE`, or in English when there is none.
  public static func text(_ key: Key, _ language: String) -> String {
    let base = String(language.lowercased().split(separator: "-").first ?? "en")
    return texts[base]?[key] ?? texts["en"]![key]!
  }

  /// Reads an amount typed as `12 500`, `12500.50` or `12 500,50`, as the web's MoneyField does:
  /// nil when it is not one.
  public static func amount(_ text: String) -> Double? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.wholeMatch(of: #/-?[0-9\s\u{00A0}]+([.,][0-9]{1,2})?/#) != nil else { return nil }
    let cleaned = trimmed.filter { !$0.isWhitespace && $0 != "\u{00A0}" }.replacingOccurrences(of: ",", with: ".")
    return Double(cleaned).flatMap { $0.isFinite ? $0 : nil }
  }
}

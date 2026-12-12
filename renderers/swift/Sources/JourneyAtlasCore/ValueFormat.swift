import Foundation

/// Formats a value from the context for a step's language, as a summary shows it.
public enum ValueFormat: String, Sendable, Decodable {
  case text, number, currency, date

  static let empty = "–"

  /// The value as text: `number`, `currency` with its ISO 4217 code, or a `YYYY-MM-DD` `date` in
  /// the long style. A value of the wrong kind is shown as it is.
  public func format(_ value: JSONValue?, language: String, currency: String? = nil) -> String {
    let locale = Locale(identifier: language)
    guard let value, value != .null, value != .string("") else { return Self.empty }
    switch self {
    case .number:
      if let n = value.number { return n.formatted(.number.locale(locale)) }
    case .currency:
      if let n = value.number, let currency {
        let digits = n.rounded() == n ? 0 : 2
        return n.formatted(.currency(code: currency).locale(locale).precision(.fractionLength(digits)))
      }
    case .date:
      if let s = value.string, let date = Self.day(s) {
        var style = Date.FormatStyle(date: .long, time: .omitted, locale: locale)
        style.timeZone = TimeZone(identifier: "UTC")!
        return date.formatted(style)
      }
    case .text:
      break
    }
    switch value {
    case .string(let s): return s
    case .number(let n): return n.rounded() == n && abs(n) < 1e15 ? String(Int64(n)) : String(n)
    case .bool(let b): return String(b)
    default:
      let data = (try? JSONEncoder().encode(value)) ?? Data()
      return String(decoding: data, as: UTF8.self)
    }
  }

  static func day(_ s: String) -> Date? {
    let parts = s.split(separator: "-").compactMap { Int($0) }
    guard s.count == 10, parts.count == 3 else { return nil }
    var c = DateComponents()
    (c.year, c.month, c.day) = (parts[0], parts[1], parts[2])
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar.date(from: c)
  }
}

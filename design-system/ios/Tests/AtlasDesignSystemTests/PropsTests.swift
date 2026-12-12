import Foundation
import Testing
@testable import AtlasDesignSystem

/// The generated props decode every component in every renderer fixture.
@Suite struct GeneratedProps {
  static let fixtures = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().appendingPathComponent("conformance/renderer-fixtures")

  func decode(_ name: String, _ props: Any) throws {
    let data = try JSONSerialization.data(withJSONObject: props)
    let d = JSONDecoder()
    switch name {
    case "Button": _ = try d.decode(ButtonProps.self, from: data)
    case "Confirmation": _ = try d.decode(ConfirmationProps.self, from: data)
    case "DateField": _ = try d.decode(DateFieldProps.self, from: data)
    case "Form": _ = try d.decode(FormProps.self, from: data)
    case "LineItems": _ = try d.decode(LineItemsProps.self, from: data)
    case "MoneyField": _ = try d.decode(MoneyFieldProps.self, from: data)
    case "Notice": _ = try d.decode(NoticeProps.self, from: data)
    case "QrCode": _ = try d.decode(QrCodeProps.self, from: data)
    case "ReviewAndConfirm": _ = try d.decode(ReviewAndConfirmProps.self, from: data)
    case "SummaryItem": _ = try d.decode(SummaryItemProps.self, from: data)
    case "SummaryList": _ = try d.decode(SummaryListProps.self, from: data)
    case "TextField": _ = try d.decode(TextFieldProps.self, from: data)
    case "Waiting": _ = try d.decode(WaitingProps.self, from: data)
    default: Issue.record("no props type for \(name)")
    }
  }

  func walk(_ v: Any, _ f: (String, Any) throws -> Void) rethrows {
    if let a = v as? [Any] { for x in a { try walk(x, f) } }
    else if let o = v as? [String: Any] {
      if let c = o["component"] as? String { try f(String(c.split(separator: "@")[0]), o["props"] ?? [String: Any]()) }
      for x in o.values { try walk(x, f) }
    }
  }

  @Test func everyFixtureDecodes() throws {
    var seen = Set<String>()
    let files = FileManager.default.enumerator(at: Self.fixtures, includingPropertiesForKeys: nil)!
      .compactMap { $0 as? URL }.filter { $0.lastPathComponent.hasSuffix(".ios.json") }
    #expect(files.filter { !$0.path.contains("/oldest/") }.count == 152)
    for url in files {
      let json = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
      let view = (json["representation"] as! [String: Any])["view"] as Any
      try walk(view) { name, props in
        try decode(name, props)
        seen.insert(name)
      }
    }
    #expect(seen.count == atlasComponents.count)
  }

  /// A value from a newer version of a schema reads as the enum's fallback, so the step still draws.
  @Test func unknownEnumValuesReadAsTheirFallback() throws {
    let d = JSONDecoder()
    let button = try d.decode(ButtonProps.self, from: Data(#"{"label":"Save","action":"save","variant":"ghost"}"#.utf8))
    #expect(button.variant == .secondary)
    let notice = try d.decode(NoticeProps.self, from: Data(#"{"tone":"celebration","message":"Done"}"#.utf8))
    #expect(notice.tone == .info)
    let item = try d.decode(SummaryItemProps.self, from: Data(#"{"label":"Due","value":"invoice.due","format":"duration"}"#.utf8))
    #expect(item.format == .text)
    let field = try d.decode(TextFieldProps.self, from: Data(#"{"label":"Code","bind":"code","inputType":"otp"}"#.utf8))
    #expect(field.inputType == .text)
    // Known values are read as themselves.
    #expect(try d.decode(ButtonProps.self, from: Data(#"{"label":"Delete","action":"delete","variant":"danger"}"#.utf8)).variant == .danger)
  }

  /// The oldest supported iOS app, with only the components in design-system/supported.json, draws
  /// every step of the journeys offered on iOS: as the engines draw it for that app, under oldest/
  /// when that differs, each step names only those components, or is an accepted fallback.
  @Test func theOldestSupportedAppDrawsEveryStepOfItsJourneys() throws {
    let repo = Self.fixtures.deletingLastPathComponent().deletingLastPathComponent()
    func object(_ path: String) throws -> [String: Any] {
      try JSONSerialization.jsonObject(with: Data(contentsOf: repo.appendingPathComponent(path))) as! [String: Any]
    }
    let supported = try object("design-system/supported.json")
    let app = (supported["platforms"] as! [String: Any])["ios"] as! [String: Any]
    let has = Set(app["components"] as! [String])
    let accepted = (supported["accepted"] as? [String: Any]) ?? [:]
    let current = Dictionary(uniqueKeysWithValues: atlasComponents.map { ($0.component, $0.major) })
    func refs(_ v: Any, _ out: inout [String]) {
      if let a = v as? [Any] { for x in a { refs(x, &out) } }
      else if let o = v as? [String: Any] {
        if let c = o["component"] as? String { out.append(c.contains("@") ? c : "\(c)@\(current[c] ?? 0)") }
        for x in o.values { refs(x, &out) }
      }
    }
    let files = FileManager.default.enumerator(at: Self.fixtures, includingPropertiesForKeys: nil)!
      .compactMap { $0 as? URL }.filter { $0.lastPathComponent.hasSuffix(".ios.json") && !$0.path.contains("/oldest/") }
    var checked = 0
    for url in files {
      let relative = String(url.path.dropFirst(Self.fixtures.path.count + 1))
      let parts = relative.split(separator: "/").map(String.init)
      let channels = try object("journeys/\(parts[0]).json")["channels"] as! [String]
      guard channels.contains("ios") else { continue }
      checked += 1
      let old = Self.fixtures.appendingPathComponent("oldest/\(relative)")
      let file = FileManager.default.fileExists(atPath: old.path) ? old : url
      let representation = (try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any])["representation"] as! [String: Any]
      if representation["fallback"] != nil {
        #expect(accepted["\(parts[0]).\(parts[1])"] != nil, "\(relative) is a fallback for the oldest app")
        continue
      }
      var found: [String] = []
      refs(representation["view"] as Any, &found)
      for ref in found { #expect(has.contains(ref), "\(relative): the oldest supported app cannot draw \(ref)") }
    }
    #expect(checked > 0)
  }

  @Test func tokensAndComponents() {
    #expect(AtlasTokens.colorBackground == ColorToken(light: 0xFFFFFF, dark: 0x111318))
    #expect(AtlasTokens.space4 == 16)
    #expect(atlasComponents.contains { $0 == ("Form", 3) })
    #expect(FormProps.component == "Form" && FormProps.major == 3)
  }
}

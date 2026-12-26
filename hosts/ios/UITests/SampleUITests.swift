import XCTest

/// The sample app in the simulator: J-014 from start to sent against a real engine, closing its
/// sheet half-way and continuing the same invoice, and the
/// accessibility audit on every screen it passes and on one state of each step in the gallery.
/// The engine comes from `ATLAS_ENGINE`; xcodebuild passes it to the tests as
/// `TEST_RUNNER_ATLAS_ENGINE`. Without one, the end-to-end test is skipped.
@MainActor
final class SampleUITests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws {
    continueAfterFailure = true
  }

  /// Runs the accessibility audit on what is on screen, and reports every issue it finds with the
  /// element it is about, rather than only the first.
  private func audit(_ screen: String, file: StaticString = #filePath, line: UInt = #line) throws {
    // Navigation bars cap the size of their text and show it in the Large Content Viewer instead,
    // which the audit does not see: what is in them is the system's.
    let bars = app.navigationBars.allElementsBoundByIndex.map(\.frame)
    var issues: [String] = []
    try app.performAccessibilityAudit { issue in
      if let frame = issue.element?.frame, bars.contains(where: { $0.contains(frame) }) { return true }
      let element = issue.element.map { "\($0.elementType) '\($0.label)' \($0.frame)" } ?? "no element"
      issues.append("\(issue.compactDescription): \(element). \(issue.detailedDescription)")
      return true
    }
    XCTAssertTrue(issues.isEmpty, "\(screen):\n" + issues.joined(separator: "\n"), file: file, line: line)
  }

  private func launch() {
    if let engine = ProcessInfo.processInfo.environment["ATLAS_ENGINE"] {
      app.launchEnvironment["ATLAS_ENGINE"] = engine
    }
    app.launch()
  }

  /// Waits for any element, text or control, whose label contains `text`.
  private func waitFor(_ text: String, timeout: TimeInterval = 15) {
    let element = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    XCTAssertTrue(element.waitForExistence(timeout: timeout), "\(text) did not appear. On screen:\n\(app.debugDescription)")
  }

  private func type(_ label: String, _ text: String) {
    let field = app.descendants(matching: .any).matching(NSPredicate(format: "elementType == %d OR elementType == %d", XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue)).matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 5), "no field \(label)")
    field.tap()
    field.typeText(text)
  }

  private func tap(_ label: String) {
    let button = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 5), "no button \(label)")
    if !button.isHittable { app.swipeUp() }
    button.tap()
  }

  func testTheHomeScreenPassesTheAudit() throws {
    launch()
    XCTAssertTrue(app.buttons["Send an invoice"].waitForExistence(timeout: 10))
    try audit("home")
  }

  func testSendsAnInvoice() throws {
    guard ProcessInfo.processInfo.environment["ATLAS_ENGINE"] != nil else { throw XCTSkip("no engine given") }
    launch()
    tap("Send an invoice")

    waitFor("Who is the invoice for?")
    try audit("Who is the invoice for?")
    type("Client name", "Acme AB")
    type("Client email", "billing@acme.example")
    tap("Save")

    // Closed half-way, the invoice is continued where it was.
    waitFor("What are you charging for?")
    tap("Close")
    tap("Continue the invoice")
    waitFor("What are you charging for?")
    try audit("What are you charging for?")
    type("Description", "Design, November")
    type("Amount (SEK)", "12500")
    type("Total amount", "12500")
    tap("Due date")
    tap("Next")

    waitFor("Send invoice")
    waitFor("Acme AB")
    try audit("Acme AB")
    tap("Send invoice")

    waitFor("invoice sent to Acme AB")
    try audit("invoice sent to Acme AB")
    // Once sent, the sheet says so, and the next invoice starts afresh.
    tap("Done")
    XCTAssertTrue(app.buttons["Send an invoice"].waitForExistence(timeout: 5))
  }

  /// One state of each step, as the design system's snapshot tests draw them.
  func testTheGalleryPassesTheAudit() throws {
    launch()
    tap("Design system gallery")
    // In the gallery's order, which is alphabetical, since the list only scrolls down.
    let names = [
      "J-014/add-client/filled-in.en",
      "J-014/confirm-details/filled-in.en",
      "J-014/create-invoice/filled-in.en",
      "J-014/invoice-sent/filled-in.en",
      "J-014/send-failed/filled-in.en",
      "J-015/choose-device/scan-qr.en",
      "J-015/failed/expired.en",
      "J-015/waiting-app/enter-code.en",
      "J-015/waiting-qr/scan-qr.en",
    ]
    for name in names {
      let link = app.buttons[name]
      for _ in 0..<12 where !link.isHittable { app.swipeUp() }
      // A row that only shows its top edge counts as hittable, but a tap on it misses. The drag is
      // held first, so the list does not go on scrolling when it ends.
      if link.frame.maxY > app.frame.maxY - 60 {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
          .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)))
      }
      link.tap()
      XCTAssertTrue(app.navigationBars[name].waitForExistence(timeout: 5), name)
      try audit(name)
      app.navigationBars.buttons.element(boundBy: 0).tap()
    }
  }
}

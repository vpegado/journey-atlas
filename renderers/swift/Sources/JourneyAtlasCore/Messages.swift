import Foundation

/// The renderer's own text: notices and errors that come from the renderer, not from a journey.
/// Journey copy arrives already in the step's language from the engine.
public struct Messages: Sendable {
  public enum Key: String, Sendable, CaseIterable {
    case conflict, invalidInput, guardFailed, notAllowed, finished, notFound, unavailable, offline, unsupported,
      signInNeeded, sessionEnded, notFoundSignIn, signIn,
      continueInBrowser, updateApp, fieldRequired = "field.required", fieldNumber = "field.number", fieldDate = "field.date",
      fieldInvalid = "field.invalid"
  }

  public static let defaults: [String: [Key: String]] = [
    "en": [
      .conflict: "This step changed on another device or in another window. Here is where the journey is now.",
      .invalidInput: "Check the highlighted fields.",
      .guardFailed: "Some details are missing or not valid. Check them and try again.",
      .notAllowed: "That can't be done at this step.",
      .finished: "This journey has already ended.",
      .notFound: "We couldn't find this journey.",
      .unavailable: "The service isn't responding. Try again in a moment.",
      .offline: "We couldn't reach the service. Check your connection and try again.",
      .signInNeeded: "You need to sign in to continue.",
      .sessionEnded: "Your session has ended.",
      .notFoundSignIn: "We couldn't find this journey. If it is yours, sign in to see it.",
      .signIn: "Sign in",
      .unsupported: "This step needs a newer version of the app.",
      .continueInBrowser: "Continue in the browser",
      .updateApp: "Update the app",
      .fieldRequired: "Fill in this field.",
      .fieldNumber: "Enter a number.",
      .fieldDate: "Enter a date.",
      .fieldInvalid: "This value can't be used.",
    ],
    "sv": [
      .conflict: "Steget ändrades på en annan enhet eller i ett annat fönster. Så här ser resan ut nu.",
      .invalidInput: "Kontrollera de markerade fälten.",
      .guardFailed: "Några uppgifter saknas eller är ogiltiga. Kontrollera dem och försök igen.",
      .notAllowed: "Det går inte att göra i det här steget.",
      .finished: "Den här resan är redan avslutad.",
      .notFound: "Vi hittade inte resan.",
      .unavailable: "Tjänsten svarar inte. Försök igen om en stund.",
      .offline: "Det gick inte att nå tjänsten. Kontrollera anslutningen och försök igen.",
      .signInNeeded: "Du behöver logga in för att fortsätta.",
      .sessionEnded: "Din session har avslutats.",
      .notFoundSignIn: "Vi hittade inte resan. Om den är din kan du logga in för att se den.",
      .signIn: "Logga in",
      .unsupported: "Det här steget behöver en nyare version av appen.",
      .continueInBrowser: "Fortsätt i webbläsaren",
      .updateApp: "Uppdatera appen",
      .fieldRequired: "Fyll i fältet.",
      .fieldNumber: "Ange ett tal.",
      .fieldDate: "Ange ett datum.",
      .fieldInvalid: "Värdet kan inte användas.",
    ],
  ]

  private let table: [String: [Key: String]]

  /// The defaults, with more languages or other text by language and key. Keys left out fall
  /// back to English.
  public init(_ overrides: [String: [Key: String]] = [:]) {
    var table = Self.defaults
    for (language, texts) in overrides { table[language.lowercased(), default: [:]].merge(texts) { _, new in new } }
    self.table = table
  }

  /// The text for a key in a language, such as `sv` or `sv-SE`, falling back to English.
  public func text(_ key: Key, _ language: String) -> String {
    let lang = language.lowercased()
    let base = String(lang.split(separator: "-").first ?? "")
    return table[lang]?[key] ?? table[base]?[key] ?? table["en"]?[key] ?? Self.defaults["en"]![key]!
  }

  /// Turns an engine field error, which is English for developers, into text for the user.
  public func field(_ engineMessage: String, _ language: String) -> String {
    if engineMessage == "is required" { return text(.fieldRequired, language) }
    if engineMessage == "must be a number" { return text(.fieldNumber, language) }
    if engineMessage.hasPrefix("must be a date") { return text(.fieldDate, language) }
    return text(.fieldInvalid, language)
  }
}

package journeyatlas.renderer

/**
 * The renderer's own text: notices and errors that come from the renderer, not from a journey.
 * Journey copy arrives already in the step's language from the engine. [overrides] adds languages
 * or changes text, by language and key; keys left out fall back to English.
 */
public class Messages(overrides: Map<String, Map<Key, String>> = emptyMap()) {
    public enum class Key {
        Conflict, InvalidInput, GuardFailed, NotAllowed, Finished, NotFound, Unavailable, Offline, Unsupported,
        SignInNeeded, SessionEnded, NotFoundSignIn, SignIn,
        ContinueInBrowser, UpdateApp, FieldRequired, FieldNumber, FieldDate, FieldInvalid,
    }

    private val table: Map<String, Map<Key, String>> =
        (DEFAULTS.keys + overrides.keys.map { it.lowercase() }).associateWith { lang ->
            DEFAULTS[lang].orEmpty() + overrides.entries.filter { it.key.lowercase() == lang }.flatMap { it.value.entries }.associate { it.toPair() }
        }

    /** The text for a key in a language, such as `sv` or `sv-SE`, falling back to English. */
    public fun text(key: Key, language: String): String {
        val lang = language.lowercase()
        return table[lang]?.get(key) ?: table[lang.substringBefore('-')]?.get(key) ?: table["en"]?.get(key) ?: DEFAULTS.getValue("en").getValue(key)
    }

    /** Turns an engine field error, which is English for developers, into text for the user. */
    public fun field(engineMessage: String, language: String): String = when {
        engineMessage == "is required" -> text(Key.FieldRequired, language)
        engineMessage == "must be a number" -> text(Key.FieldNumber, language)
        engineMessage.startsWith("must be a date") -> text(Key.FieldDate, language)
        else -> text(Key.FieldInvalid, language)
    }

    public companion object {
        public val DEFAULTS: Map<String, Map<Key, String>> = mapOf(
            "en" to mapOf(
                Key.Conflict to "This step changed on another device or in another window. Here is where the journey is now.",
                Key.InvalidInput to "Check the highlighted fields.",
                Key.GuardFailed to "Some details are missing or not valid. Check them and try again.",
                Key.NotAllowed to "That can't be done at this step.",
                Key.Finished to "This journey has already ended.",
                Key.NotFound to "We couldn't find this journey.",
                Key.Unavailable to "The service isn't responding. Try again in a moment.",
                Key.Offline to "We couldn't reach the service. Check your connection and try again.",
                Key.SignInNeeded to "You need to sign in to continue.",
                Key.SessionEnded to "Your session has ended.",
                Key.NotFoundSignIn to "We couldn't find this journey. If it is yours, sign in to see it.",
                Key.SignIn to "Sign in",
                Key.Unsupported to "This step needs a newer version of the app.",
                Key.ContinueInBrowser to "Continue in the browser",
                Key.UpdateApp to "Update the app",
                Key.FieldRequired to "Fill in this field.",
                Key.FieldNumber to "Enter a number.",
                Key.FieldDate to "Enter a date.",
                Key.FieldInvalid to "This value can't be used.",
            ),
            "sv" to mapOf(
                Key.Conflict to "Steget ändrades på en annan enhet eller i ett annat fönster. Så här ser resan ut nu.",
                Key.InvalidInput to "Kontrollera de markerade fälten.",
                Key.GuardFailed to "Några uppgifter saknas eller är ogiltiga. Kontrollera dem och försök igen.",
                Key.NotAllowed to "Det går inte att göra i det här steget.",
                Key.Finished to "Den här resan är redan avslutad.",
                Key.NotFound to "Vi hittade inte resan.",
                Key.Unavailable to "Tjänsten svarar inte. Försök igen om en stund.",
                Key.Offline to "Det gick inte att nå tjänsten. Kontrollera anslutningen och försök igen.",
                Key.SignInNeeded to "Du behöver logga in för att fortsätta.",
                Key.SessionEnded to "Din session har avslutats.",
                Key.NotFoundSignIn to "Vi hittade inte resan. Om den är din kan du logga in för att se den.",
                Key.SignIn to "Logga in",
                Key.Unsupported to "Det här steget behöver en nyare version av appen.",
                Key.ContinueInBrowser to "Fortsätt i webbläsaren",
                Key.UpdateApp to "Uppdatera appen",
                Key.FieldRequired to "Fyll i fältet.",
                Key.FieldNumber to "Ange ett tal.",
                Key.FieldDate to "Ange ett datum.",
                Key.FieldInvalid to "Värdet kan inte användas.",
            ),
        )
    }
}

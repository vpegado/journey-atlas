package journeyatlas.designsystem

/**
 * The design system's own words, in the step's language, for what a journey's copy does not give:
 * a field's error before the engine sees it, and labels a component falls back on.
 */
public object AtlasWords {
    public enum class Key { Required, InvalidAmount, ChooseDate, ClearDate, Description, Amount, AddLine, Remove, RequiredMark, Ok, Cancel }

    private val texts: Map<String, Map<Key, String>> = mapOf(
        "en" to mapOf(
            Key.Required to "Fill in this field.", Key.InvalidAmount to "Enter an amount, such as 1 250.50.",
            Key.ChooseDate to "Choose a date", Key.ClearDate to "Clear", Key.Description to "Description",
            Key.Amount to "Amount", Key.AddLine to "Add line", Key.Remove to "Remove", Key.RequiredMark to "required",
            Key.Ok to "OK", Key.Cancel to "Cancel",
        ),
        "sv" to mapOf(
            Key.Required to "Fyll i det här fältet.", Key.InvalidAmount to "Ange ett belopp, till exempel 1 250,50.",
            Key.ChooseDate to "Välj datum", Key.ClearDate to "Rensa", Key.Description to "Beskrivning",
            Key.Amount to "Belopp", Key.AddLine to "Lägg till rad", Key.Remove to "Ta bort", Key.RequiredMark to "obligatoriskt",
            Key.Ok to "OK", Key.Cancel to "Avbryt",
        ),
    )

    /** The text for a key in a language such as `sv-SE`, or in English when there is none. */
    public fun text(key: Key, language: String): String {
        val base = language.lowercase().substringBefore('-')
        return texts[base]?.get(key) ?: texts.getValue("en").getValue(key)
    }

    private val money = Regex("""^-?[\d\s ]+([.,]\d{1,2})?$""")

    /** Reads an amount typed as `12 500`, `12500.50` or `12 500,50`, as the web's MoneyField does. */
    public fun amount(text: String): Double? {
        val trimmed = text.trim()
        if (!money.matches(trimmed)) return null
        return trimmed.filterNot { it.isWhitespace() || it == ' ' }.replace(',', '.').toDoubleOrNull()?.takeIf { it.isFinite() }
    }
}

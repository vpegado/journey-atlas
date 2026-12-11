package journeyatlas.renderer

import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

/** Formats a value from the context for a step's language, as a summary shows it. */
public enum class ValueFormat {
    Text, Number, Currency, Date;

    /**
     * The value as text: [Number], [Currency] with its ISO 4217 code, or a `YYYY-MM-DD` [Date] in
     * the long style. A value of the wrong kind is shown as it is.
     */
    public fun format(value: JsonElement?, language: String, currency: String? = null): String {
        if (value.isEmptyValue) return EMPTY
        val locale = Locale.forLanguageTag(language)
        val primitive = value as? JsonPrimitive
        val number = primitive?.takeUnless { it.isString }?.doubleOrNull
        when (this) {
            Number -> if (number != null) return NumberFormat.getNumberInstance(locale).format(number)
            Currency -> if (number != null && currency != null) {
                val f = NumberFormat.getCurrencyInstance(locale)
                f.currency = java.util.Currency.getInstance(currency)
                val digits = if (number % 1.0 == 0.0) 0 else 2
                f.minimumFractionDigits = digits
                f.maximumFractionDigits = digits
                return f.format(number)
            }
            Date -> if (primitive?.isString == true) {
                runCatching { LocalDate.parse(primitive.content) }.getOrNull()?.let {
                    return it.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).withLocale(locale))
                }
            }
            Text -> {}
        }
        return when {
            primitive == null -> value.toString()
            primitive.isString -> primitive.content
            number != null -> if (number % 1.0 == 0.0 && kotlin.math.abs(number) < 1e15) number.toLong().toString() else number.toString()
            else -> primitive.booleanOrNull?.toString() ?: primitive.content
        }
    }

    public companion object {
        internal const val EMPTY: String = "–"

        /** The format a summary's `format` prop names, or [Text]. */
        public fun of(name: String?): ValueFormat = entries.firstOrNull { it.name.equals(name, ignoreCase = true) } ?: Text
    }
}

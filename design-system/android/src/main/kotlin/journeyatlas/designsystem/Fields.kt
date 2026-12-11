package journeyatlas.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import journeyatlas.designsystem.generated.DateFieldProps
import journeyatlas.designsystem.generated.LineItemsProps
import journeyatlas.designsystem.generated.MoneyFieldProps
import journeyatlas.designsystem.generated.TextFieldProps
import journeyatlas.renderer.ValueFormat
import journeyatlas.renderer.ui.RenderScope
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

/** Whether a field's value counts as not filled in. */
internal fun isEmpty(value: JsonElement?): Boolean = when (value) {
    null, JsonNull -> true
    is JsonArray -> value.isEmpty()
    is JsonPrimitive -> value.isString && value.content.isBlank()
    else -> false
}

/** A field's error: the engine's, or the design system's own once a submit found it empty. */
internal fun fieldError(scope: RenderScope, bind: String, required: Boolean, showMissing: Boolean): String? =
    scope.error(bind) ?: if (showMissing && required && isEmpty(scope.value(bind))) AtlasWords.text(AtlasWords.Key.Required, scope.language) else null

/** A label with the required mark, which TalkBack reads as a word. */
@Composable
private fun FieldLabel(label: String, required: Boolean) {
    Text(if (required) "$label *" else label)
}

private fun Double.plain(): String = if (this == Math.rint(this) && !isInfinite()) toLong().toString() else toString()

/** TextField 2: a single line of text, with the keyboard its input type asks for. */
@Composable
internal fun AtlasTextField(props: TextFieldProps, scope: RenderScope) {
    var text by rememberSaveable(props.bind) { mutableStateOf((scope.value(props.bind) as? JsonPrimitive)?.contentOrNull.orEmpty()) }
    val required = props.required == true
    val error = fieldError(scope, props.bind, required, LocalShowMissing.current)
    val keyboard = when (props.inputType) {
        TextFieldProps.InputType.Email -> KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Email)
        TextFieldProps.InputType.Tel -> KeyboardOptions(keyboardType = KeyboardType.Phone)
        TextFieldProps.InputType.Url -> KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri)
        else -> KeyboardOptions.Default
    }
    OutlinedTextField(
        value = text,
        onValueChange = {
            text = it
            scope.setValue(props.bind, JsonPrimitive(it))
        },
        modifier = Modifier.fillMaxWidth(),
        label = { FieldLabel(props.label, required) },
        supportingText = (error ?: props.hint)?.let { { Text(it) } },
        isError = error != null,
        singleLine = true,
        keyboardOptions = keyboard,
    )
}

/**
 * MoneyField 1: an amount in a fixed currency. The value is a number; text that is not an amount is
 * kept as typed, so the engine says what is wrong with it.
 */
@Composable
internal fun AtlasMoneyField(props: MoneyFieldProps, scope: RenderScope) {
    var text by rememberSaveable(props.bind) {
        mutableStateOf((scope.value(props.bind) as? JsonPrimitive)?.let { it.doubleOrNull?.plain() ?: it.contentOrNull }.orEmpty())
    }
    val required = props.required == true
    val showMissing = LocalShowMissing.current
    val invalid = showMissing && text.isNotBlank() && AtlasWords.amount(text) == null
    val error = if (invalid) AtlasWords.text(AtlasWords.Key.InvalidAmount, scope.language) else fieldError(scope, props.bind, required, showMissing)
    OutlinedTextField(
        value = text,
        onValueChange = { typed ->
            text = typed
            val value = when {
                typed.isBlank() -> JsonNull
                else -> AtlasWords.amount(typed)?.let(::JsonPrimitive) ?: JsonPrimitive(typed)
            }
            scope.setValue(props.bind, value)
        },
        modifier = Modifier.fillMaxWidth(),
        label = { FieldLabel(props.label, required) },
        suffix = { Text(props.currency) },
        supportingText = error?.let { { Text(it) } },
        isError = error != null,
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
    )
}

/**
 * DateField 2: a calendar date with Material's date picker, sent as YYYY-MM-DD. Until one is
 * chosen, it offers to choose one, so no date is sent that the person did not pick.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AtlasDateField(props: DateFieldProps, scope: RenderScope) {
    val language = scope.language
    val required = props.required == true
    val error = fieldError(scope, props.bind, required, LocalShowMissing.current)
    val date = (scope.value(props.bind) as? JsonPrimitive)?.contentOrNull?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    var picking by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(Space.s1)) {
        Text(if (required) "${props.label} *" else props.label, style = MaterialTheme.typography.labelLarge)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s2)) {
            OutlinedButton(
                { picking = true },
                shape = RoundedCornerShape(Space.radius),
                modifier = Modifier.weight(1f).control().semantics { contentDescription = "${props.label}, ${date?.let { ValueFormat.Date.format(JsonPrimitive(it.toString()), language) } ?: AtlasWords.text(AtlasWords.Key.ChooseDate, language)}" },
            ) {
                Text(date?.let { ValueFormat.Date.format(JsonPrimitive(it.toString()), language) } ?: AtlasWords.text(AtlasWords.Key.ChooseDate, language))
            }
            if (date != null && !required) {
                TextButton({ scope.setValue(props.bind, JsonNull) }, Modifier.control()) { Text(AtlasWords.text(AtlasWords.Key.ClearDate, language)) }
            }
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
    }
    if (picking) {
        val state = rememberDatePickerState(
            initialSelectedDateMillis = (date ?: LocalDate.now()).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
        )
        DatePickerDialog(
            onDismissRequest = { picking = false },
            confirmButton = {
                TextButton({
                    state.selectedDateMillis?.let {
                        scope.setValue(props.bind, JsonPrimitive(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()))
                    }
                    picking = false
                }) { Text(AtlasWords.text(AtlasWords.Key.Ok, language)) }
            },
            dismissButton = { TextButton({ picking = false }) { Text(AtlasWords.text(AtlasWords.Key.Cancel, language)) } },
        ) { DatePicker(state) }
    }
}

/**
 * LineItems 1: lines of a description and an amount. Fully empty rows are left out of the value;
 * a started row is sent as it is, so the engine says what it is missing.
 */
@Composable
internal fun AtlasLineItems(props: LineItemsProps, scope: RenderScope) {
    val language = scope.language
    val required = props.required == true
    val error = fieldError(scope, props.bind, required, LocalShowMissing.current)
    var rows by remember(props.bind) {
        val lines = (scope.value(props.bind) as? JsonArray).orEmpty().map { line ->
            val o = line as? JsonObject
            val description = (o?.get("description") as? JsonPrimitive)?.contentOrNull.orEmpty()
            val amount = (o?.get("amount") as? JsonPrimitive)?.let { it.doubleOrNull?.plain() ?: it.contentOrNull }.orEmpty()
            description to amount
        }
        mutableStateOf(lines.ifEmpty { listOf("" to "") })
    }
    fun update(next: List<Pair<String, String>>) {
        rows = next
        val value = next.mapNotNull { (description, amount) ->
            val d = description.trim()
            val a = amount.trim()
            if (d.isEmpty() && a.isEmpty()) return@mapNotNull null
            buildJsonObject {
                put("description", JsonPrimitive(d))
                put("amount", if (a.isEmpty()) JsonNull else AtlasWords.amount(a)?.let(::JsonPrimitive) ?: JsonPrimitive(a))
            }
        }
        scope.setValue(props.bind, JsonArray(value))
    }
    val descriptionLabel = props.descriptionLabel ?: AtlasWords.text(AtlasWords.Key.Description, language)
    val amountLabel = props.amountLabel ?: AtlasWords.text(AtlasWords.Key.Amount, language)
    val removeLabel = props.removeLabel ?: AtlasWords.text(AtlasWords.Key.Remove, language)
    Column(verticalArrangement = Arrangement.spacedBy(Space.s3)) {
        props.label?.let { Text(if (required) "$it *" else it, style = MaterialTheme.typography.labelLarge) }
        rows.forEachIndexed { index, (description, amount) ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s2)) {
                OutlinedTextField(
                    description,
                    { update(rows.toMutableList().also { r -> r[index] = it to r[index].second }) },
                    Modifier.weight(3f).semantics { contentDescription = "$descriptionLabel, ${index + 1}" },
                    label = { Text(descriptionLabel) },
                    singleLine = true,
                )
                OutlinedTextField(
                    amount,
                    { update(rows.toMutableList().also { r -> r[index] = r[index].first to it }) },
                    Modifier.weight(2f).semantics { contentDescription = "$amountLabel, ${index + 1}" },
                    label = { Text(amountLabel) },
                    suffix = props.currency?.let { { Text(it) } },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                )
                IconButton(
                    { update(rows.toMutableList().also { it.removeAt(index) }.ifEmpty { listOf("" to "") }) },
                    Modifier.semantics { contentDescription = "$removeLabel, ${index + 1}" },
                ) { Text("−", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.error) }
            }
        }
        TextButton({ update(rows + ("" to "")) }, Modifier.control()) { Text("+ ${props.addLabel ?: AtlasWords.text(AtlasWords.Key.AddLine, language)}") }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
    }
}


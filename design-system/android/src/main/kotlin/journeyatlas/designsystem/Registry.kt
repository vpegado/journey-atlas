package journeyatlas.designsystem

import journeyatlas.designsystem.generated.ButtonProps
import journeyatlas.designsystem.generated.ConfirmationProps
import journeyatlas.designsystem.generated.DateFieldProps
import journeyatlas.designsystem.generated.FormProps
import journeyatlas.designsystem.generated.LineItemsProps
import journeyatlas.designsystem.generated.MoneyFieldProps
import journeyatlas.designsystem.generated.NoticeProps
import journeyatlas.designsystem.generated.QrCodeProps
import journeyatlas.designsystem.generated.ReviewAndConfirmProps
import journeyatlas.designsystem.generated.SummaryItemProps
import journeyatlas.designsystem.generated.SummaryListProps
import journeyatlas.designsystem.generated.TextFieldProps
import journeyatlas.designsystem.generated.WaitingProps
import journeyatlas.renderer.ui.ComponentRegistry

/**
 * Every component of this design system, for the journey view. Put [AtlasTheme] around it.
 *
 * ```kotlin
 * val renderer = JourneyRenderer(engine = "https://atlas.example.com/atlas", registry = atlasRegistry())
 * ```
 */
public fun atlasRegistry(): ComponentRegistry = ComponentRegistry().apply {
    register(ButtonProps.COMPONENT, ButtonProps.MAJOR, ButtonProps.serializer()) { p, s -> AtlasButton(p, s) }
    register(ConfirmationProps.COMPONENT, ConfirmationProps.MAJOR, ConfirmationProps.serializer()) { p, s -> AtlasConfirmation(p, s) }
    register(DateFieldProps.COMPONENT, DateFieldProps.MAJOR, DateFieldProps.serializer()) { p, s -> AtlasDateField(p, s) }
    register(FormProps.COMPONENT, FormProps.MAJOR, FormProps.serializer()) { p, s -> AtlasForm(p, s) }
    register(LineItemsProps.COMPONENT, LineItemsProps.MAJOR, LineItemsProps.serializer()) { p, s -> AtlasLineItems(p, s) }
    register(MoneyFieldProps.COMPONENT, MoneyFieldProps.MAJOR, MoneyFieldProps.serializer()) { p, s -> AtlasMoneyField(p, s) }
    register(NoticeProps.COMPONENT, NoticeProps.MAJOR, NoticeProps.serializer()) { p, s -> AtlasNotice(p, s) }
    register(QrCodeProps.COMPONENT, QrCodeProps.MAJOR, QrCodeProps.serializer()) { p, s -> AtlasQrCode(p, s) }
    register(ReviewAndConfirmProps.COMPONENT, ReviewAndConfirmProps.MAJOR, ReviewAndConfirmProps.serializer()) { p, s -> AtlasReviewAndConfirm(p, s) }
    register(SummaryItemProps.COMPONENT, SummaryItemProps.MAJOR, SummaryItemProps.serializer()) { p, s -> AtlasSummaryItem(p, s) }
    register(SummaryListProps.COMPONENT, SummaryListProps.MAJOR, SummaryListProps.serializer()) { _, s -> AtlasSummaryList(s) }
    register(TextFieldProps.COMPONENT, TextFieldProps.MAJOR, TextFieldProps.serializer()) { p, s -> AtlasTextField(p, s) }
    register(WaitingProps.COMPONENT, WaitingProps.MAJOR, WaitingProps.serializer()) { p, s -> AtlasWaiting(p, s) }
}

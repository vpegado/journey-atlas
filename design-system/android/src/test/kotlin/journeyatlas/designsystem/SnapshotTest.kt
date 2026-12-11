package journeyatlas.designsystem

import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import app.cash.paparazzi.TestName
import com.android.resources.NightMode
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInfo

/**
 * One step per state of J-014 and J-015, drawn on a phone in light, in dark, and at the largest
 * text size. `./gradlew recordPaparazziDebug` records them; `verifyPaparazziDebug`, which CI runs,
 * fails when one changes.
 */
class SnapshotTest {
    private var paparazzi: Paparazzi? = null

    private fun snapshots(testInfo: TestInfo, config: DeviceConfig) {
        val p = Paparazzi(deviceConfig = config, theme = "android:Theme.Material.Light.NoActionBar", maxPercentDifference = 0.1)
        paparazzi = p
        p.setup(TestName(testInfo.testClass.get().`package`?.name.orEmpty(), testInfo.testClass.get().simpleName, testInfo.testMethod.get().name))
        for (name in Fixtures.snapshots) {
            val step = Fixtures.step(name)
            p.snapshot(name = name.replace('/', '_')) { AtlasStepPreview(step) }
        }
    }

    @AfterEach
    fun tearDown() {
        paparazzi?.teardown()
    }

    @Test
    fun light(testInfo: TestInfo) = snapshots(testInfo, DeviceConfig.PIXEL_5)

    @Test
    fun dark(testInfo: TestInfo) = snapshots(testInfo, DeviceConfig.PIXEL_5.copy(nightMode = NightMode.NIGHT))

    @Test
    fun largestText(testInfo: TestInfo) = snapshots(testInfo, DeviceConfig.PIXEL_5.copy(fontScale = 2f))
}

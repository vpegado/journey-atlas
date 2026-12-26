package journeyatlas.sample

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Which addresses the manifest takes from the browser, and what the app makes of the intents it gets. */
@RunWith(RobolectricTestRunner::class)
class LinkTest {
    private val site = "https://${BuildConfig.DOMAIN}"
    private val address = "/send-first-invoice/3f2a90c1d4e5b678/set-up"

    private fun view(url: String) = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)

    @Suppress("DEPRECATION")
    private fun opensInTheApp(url: String): Boolean {
        val context = ApplicationProvider.getApplicationContext<Context>()
        return context.packageManager.queryIntentActivities(view(url).setPackage(context.packageName), 0).isNotEmpty()
    }

    @Test
    fun onlyJourneyAddressesOpenInTheApp() {
        for (path in listOf(address, "/identify-with-bankid/3f2a90c1d4e5b678")) assertEquals(path, true, opensInTheApp(site + path))
        val others = listOf("/", "/sign-in/callback", "/assets/renderer/journey.js", "/inspector/journeys/J-014", "/send-first-invoice")
        for (path in others) assertEquals(path, false, opensInTheApp(site + path))
        assertEquals(false, opensInTheApp("https://elsewhere.example$address"))
    }

    @Test
    fun anIntentGivesThePathOfAnAddressOnTheAppsOwnSite() {
        assertEquals(address, journeyLink(view("$site$address?utm_source=mail"))?.path)
        assertNull(journeyLink(view("https://elsewhere.example$address")))
        assertNull(journeyLink(view("http://${BuildConfig.DOMAIN}$address")))
        assertNull(journeyLink(Intent(Intent.ACTION_MAIN)))
    }
}

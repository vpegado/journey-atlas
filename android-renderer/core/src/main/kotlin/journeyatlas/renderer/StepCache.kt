package journeyatlas.renderer

import java.util.concurrent.ConcurrentHashMap

/**
 * The last step shown for each instance, in memory, so a view that opens an instance again, such
 * as when the person comes back to it, shows it at once and then checks for a newer version.
 */
public class StepCache {
    private val steps = ConcurrentHashMap<String, Step>()

    /** The last step shown for the instance at this URL. */
    public fun step(url: String): Step? = steps[url]

    internal fun store(url: String, step: Step) {
        steps[url] = step
    }
}

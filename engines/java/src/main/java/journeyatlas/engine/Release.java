package journeyatlas.engine;

import java.util.List;

/**
 * A journey's candidate version, and how much of its new instances it gets.
 *
 * @param current the current version, which the rest start on
 * @param candidate the version released gradually
 * @param share in percent; 0 until it is first set
 * @param changes every change to the share, the latest first
 */
public record Release(String journey, int current, int candidate, double share, List<Change> changes) {
    /** A change to a candidate's share, who made it and why. */
    public record Change(double share, String by, String reason, String at) {}
}

package journeyatlas.engine;

import java.util.List;

/**
 * What an erasure did.
 *
 * @param erased how many instances were deleted
 * @param postponed those that must be kept for now, and are deleted once their time has passed
 */
public record Erasure(int erased, List<Postponed> postponed) {
    /**
     * A finished instance its journey's {@code keepAtLeast} protects.
     *
     * @param until when it can be deleted, as history has times; null when that is not known
     */
    public record Postponed(String journey, String instance, String until, String reason) {}
}

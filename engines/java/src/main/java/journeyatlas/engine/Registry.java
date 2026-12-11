package journeyatlas.engine;

import java.util.Map;

/** The guards, side effects and providers a host gives the engine, by name. */
record Registry(Map<String, Guard> guards, Map<String, Service> services, Map<String, Provider> providers) {}

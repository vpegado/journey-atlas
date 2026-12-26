// What the journey editor reads and checks drafts with; see "Authoring" in engines/README.md. Nothing
// here changes a file, a journey, the database or an instance.
import { Copy, loadCatalog } from './copy.ts';
import type { CopyCatalog } from './copy.ts';
import { callErrors, compileJourney, pathErrors, thenErrors, tierErrors } from './journeys.ts';
import type { Schemas } from './schemas.ts';
import type { Journey, Json, JsonObject, Registry } from './types.ts';
import { isPlainObject } from './util.ts';

/** A file as read from disk: its path, relative to the host's base folder, and its text, byte for byte. */
export interface SourceFile {
  path: string;
  text: string;
}

export interface AuthoringDeps {
  journeys: Map<string, Journey>;
  schemas: Schemas;
  registry: Registry;
  /** The component schemas as given, every kept major version included. */
  components: Json[];
  /** The copy catalogs as given, in merge order. */
  catalogs: CopyCatalog[];
  defaultLocale: string;
  journeySources: SourceFile[];
  copySources: SourceFile[];
  supportedApps: Json | null;
}

export type DraftResult = { journey: Journey; copy: Copy; errors: [] } | { journey?: undefined; copy?: undefined; errors: string[] };

export class Authoring {
  private readonly deps: AuthoringDeps;
  private readonly sourceById = new Map<string, SourceFile>();

  constructor(deps: AuthoringDeps) {
    this.deps = deps;
    for (const source of deps.journeySources) {
      try {
        const id = (JSON.parse(source.text) as JsonObject).id;
        if (typeof id === 'string' && deps.journeys.has(id)) this.sourceById.set(id, source);
      } catch {
        // Not JSON: compile has already refused it.
      }
    }
  }

  /** The file a loaded journey was read from, or undefined when the host gave none. */
  source(id: string): SourceFile | undefined {
    return this.sourceById.get(id);
  }

  copySources(): SourceFile[] {
    return this.deps.copySources;
  }

  /** Everything a draft may use. */
  options(): JsonObject {
    const { registry, journeys } = this.deps;
    const refs = new Set<string>();
    for (const j of journeys.values()) {
      for (const value of Object.values((j.raw as JsonObject).context ?? {})) {
        const ref = isPlainObject(value as Json) ? (value as JsonObject).$ref : undefined;
        if (typeof ref === 'string') refs.add(ref);
      }
    }
    return {
      components: this.deps.components,
      guards: Object.keys(registry.guards).sort(),
      services: Object.keys(registry.services).sort(),
      providers: Object.keys(registry.providers).sort(),
      contextRefs: [...refs].sort(),
      supported: this.deps.supportedApps,
    };
  }

  /**
   * A draft journey compiled as the engine would compile it at startup, against the loaded schemas
   * and handlers, with the loaded copy and the draft's copy entries over it.
   */
  compile(journey: Json, copy: Json | undefined): DraftResult {
    const catalogs = [...this.deps.catalogs];
    if (copy !== undefined) catalogs.push(copy as CopyCatalog);
    const catalog = loadCatalog(catalogs);
    const resolved = new Copy(catalog, this.deps.defaultLocale);
    const result = compileJourney(journey, { schemas: this.deps.schemas, copy: resolved, registry: this.deps.registry });
    const errors = [...catalog.errors, ...result.errors];
    // A draft may go on to a loaded journey, or to itself, and its path must not be another journey's.
    if (result.journey) {
      const journeys = new Map([...this.deps.journeys, [result.journey.id, result.journey]]);
      errors.push(...tierErrors(result.journey), ...pathErrors(result.journey, journeys), ...thenErrors(result.journey, journeys), ...callErrors(result.journey, journeys));
    }
    if (errors.length > 0 || !result.journey) return { errors };
    return { journey: result.journey, copy: resolved, errors: [] };
  }
}

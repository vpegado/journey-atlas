// How a design system's elements show the components that journeys' views name. The host gives
// the renderer one of these; it holds no component names or tags of its own.

/** How one schema prop appears on the web. */
export type PropMapping =
  /**
   * An attribute on the element. With `fromContext`, the prop is a context path, and the
   * attribute gets the value found there. With `action`, the prop names an engine action: the
   * element is left out when the engine does not offer that action, and gets `data-action`.
   */
  | { attribute: string; fromContext?: true; action?: true }
  /**
   * The element's text content, for the prop that is its main copy. With `fromContext`, the prop
   * is a context path, and the text is the value found there, formatted for the step's locale by
   * the component's `format` prop (`text`, `number`, `currency` or `date`) and `currency` prop.
   */
  | { content: true; fromContext?: true }
  /** A nested component placed in a named slot. */
  | { slot: string }
  /** A prop the renderer reads for another prop and does not show itself; the text says how. */
  | { renderer: string };

export interface ComponentMapping {
  /** The element's tag name. */
  tag: string;
  props: Record<string, PropMapping>;
  /** Whether the schema's children go in the element's default slot. */
  children?: boolean;
}

/** Component name, as in a view's `component` without its `@version`, → its mapping. */
export type WebMapping = Record<string, ComponentMapping>;

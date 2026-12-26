// Keep the public declarations usable without the optional OpenTelemetry peer.
// The packed consumer with the peer checks assignability in both directions.
type AttributeValue =
  | string | number | boolean
  | (string | null | undefined)[]
  | (number | null | undefined)[]
  | (boolean | null | undefined)[];

export interface Attributes {
  [key: string]: AttributeValue | undefined;
}

type TimeInput = number | Date | [number, number];

export interface TraceState {
  set(key: string, value: string): TraceState;
  unset(key: string): TraceState;
  get(key: string): string | undefined;
  serialize(): string;
}

export interface SpanContext {
  traceId: string;
  spanId: string;
  traceFlags: number;
  isRemote?: boolean;
  traceState?: TraceState;
}

interface Link {
  context: SpanContext;
  attributes?: Attributes;
  droppedAttributesCount?: number;
}

type Exception = string | ({
  name?: string;
  message?: string;
  code?: string | number;
  stack?: string;
} & ({ name: string } | { message: string } | { code: string | number }));

// Match the peer's numeric enum without emitting a runtime dependency.
declare enum SpanStatusCode {
  UNSET = 0,
  OK = 1,
  ERROR = 2,
}

/** Structural type for the OpenTelemetry span returned by the installed tracer. */
export interface Span {
  spanContext(): SpanContext;
  setAttribute(key: string, value: AttributeValue): this;
  setAttributes(attributes: Attributes): this;
  addEvent(name: string, attributesOrTime?: Attributes | TimeInput, time?: TimeInput): this;
  addLink(link: Link): this;
  addLinks(links: Link[]): this;
  setStatus(status: { code: SpanStatusCode; message?: string }): this;
  updateName(name: string): this;
  isRecording(): boolean;
  recordException(exception: Exception, time?: TimeInput): void;
  end(time?: TimeInput): void;
}

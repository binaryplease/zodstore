// Internal, computed query shapes. These are assembled inside the process from
// already-validated inputs and never re-enter from outside, so they are the
// deliberate exception to Zod owning every shape: plain TypeScript types rather
// than Zod schemas.

/** A scalar value that can be bound to a SQLite parameter slot. */
export type SqlParameter = string | number | null;

/**
 * The set of comparison operators a field condition may use. Each maps to a
 * SQLite predicate over the field's `json_extract` expression.
 */
export interface FieldOperators<TValue> {
  /** Equal. `eq: null` compiles to `IS NULL`. */
  eq?: TValue;
  /**
   * Not equal. `ne: null` compiles to `IS NOT NULL`; on any other operand the
   * null-valued rows are kept, because a row with no value is not the named one
   * (F042).
   */
  ne?: TValue;
  /**
   * Greater than. The operand must name a value to order against: `null` is
   * refused, because a range comparison against no value has no answer — use
   * `isNull` or `eq: null` to name the rows that have no value (F046).
   */
  gt?: TValue;
  /** Greater than or equal. `null` is refused, as it is for `gt`. */
  gte?: TValue;
  /** Less than. `null` is refused, as it is for `gt`. */
  lt?: TValue;
  /** Less than or equal. `null` is refused, as it is for `gt`. */
  lte?: TValue;
  /**
   * Membership. An empty list matches nothing. A `null` in the list names the
   * rows that have no value, so `in: [null]` is `eq: null`.
   */
  in?: readonly TValue[];
  /**
   * Exclusion. An empty list matches everything, and the null-valued rows are
   * kept unless the list names `null` — they are outside the named set, not
   * outside the answer (F042). `notIn: [null]` is `ne: null`.
   */
  notIn?: readonly TValue[];
  /**
   * A **raw** SQL `LIKE` pattern (string fields), the expert escape hatch:
   * `%` and `_` in the operand are wildcards. The compiled predicate declares
   * `ESCAPE '\'`, so `\%` and `\_` match those characters literally — and, by
   * the same rule, a literal backslash must be written `\\`. For an operand
   * that comes from a user — a search box — use `contains`, `startsWith`, or
   * `endsWith` instead, which escape it for you.
   */
  like?: string;
  /** Substring match. The operand is escaped, so `%` and `_` are literal. */
  contains?: string;
  /** Prefix match. The operand is escaped, so `%` and `_` are literal. */
  startsWith?: string;
  /** Suffix match. The operand is escaped, so `%` and `_` are literal. */
  endsWith?: string;
  /**
   * `isNull: true` compiles to `IS NULL`, `false` to `IS NOT NULL`. The operand
   * must be an actual boolean: anything else is refused rather than read for
   * truthiness, so `isNull: "false"` — what an HTTP query string yields before
   * anything parses it — cannot select the rows it was written to exclude
   * (F046).
   */
  isNull?: boolean;
}

/**
 * A single field's condition: either a bare value (shorthand for `{ eq: value }`)
 * or an operator object. An operator object naming no operator — `{}`, which is
 * what the idiomatic optional-filter spread produces when the bound is unset —
 * is a condition that was not supplied, and narrows to no match rather than
 * widening (F047).
 */
export type FieldCondition<TValue> = TValue | FieldOperators<TValue>;

/**
 * Whether a field's value is a nested document worth descending into for a
 * dotted path. Arrays, dates, and functions are not: `json_extract` addresses
 * array elements by index rather than by name, and a `Date`'s keys are methods.
 */
type NestedDocument<TValue> = NonNullable<TValue> extends readonly unknown[]
  ? never
  : NonNullable<TValue> extends Date
    ? never
    : NonNullable<TValue> extends (...args: never[]) => unknown
      ? never
      : NonNullable<TValue> extends object
        ? NonNullable<TValue>
        : never;

/**
 * How deep a dotted path may go: three levels, `a`, `a.b`, `a.b.c`. The bound
 * exists because an unbounded recursive conditional hits TypeScript's
 * instantiation limit on a deeply nested schema; three levels covers every
 * document shape this store is meant to hold. Deeper paths still work at
 * runtime — `jsonExtract` validates any dotted identifier chain — they are
 * simply not reachable through the typed surface.
 */
type PathDepthBudget = [unknown, unknown, unknown];

/**
 * Every field path of a document that a `where` or `orderBy` may address: each
 * top-level field, plus dotted paths into nested objects up to
 * {@link PathDepthBudget}. This is the same path vocabulary `jsonExtract`
 * accepts and `IndexDefinition.fields` documents.
 */
export type FieldPath<
  TDocument,
  TDepth extends unknown[] = PathDepthBudget,
> = TDepth extends [unknown, ...infer TRemaining extends unknown[]]
  ? {
      [Field in keyof TDocument & string]:
        | Field
        | (NestedDocument<TDocument[Field]> extends never
            ? never
            : `${Field}.${FieldPath<NestedDocument<TDocument[Field]>, TRemaining>}`);
    }[keyof TDocument & string]
  : never;

/** The type of the value a {@link FieldPath} resolves to. */
export type ValueAtPath<TDocument, TPath> = TPath extends `${infer Head}.${infer Rest}`
  ? Head extends keyof TDocument
    ? ValueAtPath<NonNullable<TDocument[Head]>, Rest>
    : never
  : TPath extends keyof TDocument
    ? TDocument[TPath]
    : never;

/**
 * A typed where-clause over a document type. Every key is a field path of the
 * document — a top-level field or a dotted path into a nested object; every
 * value is a condition on that path. Conditions are combined with `AND`.
 *
 * Two reserved keys combine clauses instead of naming a field: `OR` holds
 * alternatives (an empty list matches nothing), `NOT` negates one nested
 * clause. Both nest arbitrarily. They are uppercase so they cannot be mistaken
 * for a field, and `createCollection` refuses an **object** schema carrying a
 * field named `OR` or `NOT` — including one under a wrapper that hides its
 * `.shape`, such as `.transform()`, `.pipe()`, `.brand()` or `.default()`, and
 * on both sides of a `.pipe()`.
 *
 * It stays a strong default rather than a proof. A `.transform()` that adds or
 * renames a field declares its output in a function body, which no reader can
 * see into, and a schema whose fields are not one readable shape — a union of
 * object schemas, an intersection — contributes no names and reaches a
 * collection only under `{ enforceDefaults: false }`. Do not name a field `OR`
 * or `NOT`.
 */
export type Where<TDocument> = {
  [Path in FieldPath<TDocument>]?: FieldCondition<ValueAtPath<TDocument, Path>>;
} & {
  /** Alternatives, joined with `OR`. An empty list matches nothing. */
  OR?: Where<TDocument>[];
  /** One nested clause, negated. */
  NOT?: Where<TDocument>;
};

/** Sort direction for an `orderBy` clause. */
export type SortDirection = "asc" | "desc";

/** A single ordering instruction over a document field path. */
export interface OrderBy<TDocument> {
  field: FieldPath<TDocument>;
  direction?: SortDirection;
}

/** Options accepted by `find` / `findOne` / `count`. */
export interface QueryOptions<TDocument> {
  where?: Where<TDocument>;
  orderBy?: OrderBy<TDocument> | OrderBy<TDocument>[];
  limit?: number;
  offset?: number;
}

/**
 * The input type of a Zod schema, read from the schema type itself: Zod 4
 * carries it at `_zod.input`, Zod 3 at `_input`. Reading it structurally keeps
 * {@link UpdatePatch} correct on both declared peer majors.
 */
type SchemaInput<TSchema> = TSchema extends { _zod: { input: infer Input } }
  ? Input
  : TSchema extends { _input: infer Input }
    ? Input
    : unknown;

/**
 * The schema one wrapper wraps, or `never` when the schema is not a wrapper. It
 * follows the same keys, in the same order, as `innerDeclaredSchema` in
 * `src/schema-shape.ts`: `innerType` (`.optional()`, `.nullable()`,
 * `.default()`, `.catch()`, `.readonly()`), `in` (`.pipe()`, and `.transform()`
 * in Zod 4), `schema` (Zod 3's `.transform()` and `.refine()`), Zod 3's
 * `ZodBranded`, and `getter` (`z.lazy()`). A union, an intersection, a record
 * and an array are not wrappers.
 */
type WrappedSchema<TSchema> = TSchema extends { _zod: { def: infer Definition } }
  ? Definition extends { innerType: infer Inner }
    ? Inner
    : Definition extends { in: infer Inner }
      ? Inner
      : Definition extends { getter: () => infer Inner }
        ? Inner
        : never
  : TSchema extends { _def: infer Definition }
    ? Definition extends { innerType: infer Inner }
      ? Inner
      : Definition extends { in: infer Inner }
        ? Inner
        : Definition extends { schema: infer Inner }
          ? Inner
          : Definition extends { typeName: infer TypeName; type: infer Inner }
            ? `${TypeName & string}` extends "ZodBranded"
              ? Inner
              : never
            : Definition extends { getter: () => infer Inner }
              ? Inner
              : never
    : never;

/** How many wrappers {@link ObjectSchema} looks through, as `MAX_WRAPPER_DEPTH` does at runtime. */
type WrapperDepthBudget = [unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown];

/**
 * The object schema under a schema's wrappers, or `never` when there is none.
 * Both majors' `ZodObject` expose their fields at `shape`.
 */
type ObjectSchema<TSchema, TDepth extends unknown[] = WrapperDepthBudget> = TSchema extends {
  shape: object;
}
  ? TSchema
  : TDepth extends [unknown, ...infer TRemaining extends unknown[]]
    ? ObjectSchema<WrappedSchema<TSchema>, TRemaining>
    : never;

/**
 * Whether an object's input type takes keys it does not declare: a
 * `.passthrough()` object and a `.catchall()` object carry a string index
 * signature, a closed one does not.
 */
type TakesUndeclaredKeys<TInput> = string extends keyof TInput ? true : false;

/**
 * The closed object schema under a field's wrappers, or `never` — the type-level
 * reading of `readClosedObjectShape`, which decides where `update` merges.
 */
type ClosedObjectSchema<TSchema> =
  ObjectSchema<TSchema> extends infer TObject
    ? [TObject] extends [never]
      ? never
      : TakesUndeclaredKeys<SchemaInput<TObject>> extends true
        ? never
        : TObject
    : never;

/**
 * Every key of an object's input, optional, each typed by {@link FieldPatch}
 * when the object declares it. A key the object does not declare — under a
 * `.passthrough()` document — keeps its input type.
 */
type ObjectPatch<TInput, TShape> = {
  [Key in keyof TInput]?: Key extends keyof TShape ? FieldPatch<TShape[Key]> : TInput[Key];
};

/**
 * What an `update` patch may hold for one field. Where the schema declares the
 * field as a closed object, under any wrappers, the patch may name any subset of
 * its members, `ref()` members included, because `update` merges it into the
 * stored object; the wrappers' own values (`null` under `.nullable()`) stay
 * allowed. Any other field takes its full input type, because `update`
 * replaces it wholesale: a record, a `.passthrough()` or `.catchall()` object, a
 * union, an intersection, an array, a scalar.
 */
type FieldPatch<TFieldSchema> =
  ClosedObjectSchema<TFieldSchema> extends infer TObject
    ? [TObject] extends [never]
      ? SchemaInput<TFieldSchema>
      : TObject extends { shape: infer TShape }
        ?
            | Exclude<SchemaInput<TFieldSchema>, object>
            | ObjectPatch<SchemaInput<TObject>, TShape>
        : never
    : never;

/**
 * The patch `update` accepts for a collection of this schema (#23). Every
 * top-level key is optional, and a field the schema declares as a closed object
 * takes a nested patch, at every depth, that may leave out any of its members —
 * the same rule the runtime deep merge applies. A schema with no object at its
 * top takes `Partial` of its input, as `update` did before.
 */
export type UpdatePatch<TSchema> =
  ObjectSchema<TSchema> extends infer TObject
    ? [TObject] extends [never]
      ? Partial<SchemaInput<TSchema>>
      : TObject extends { shape: infer TShape }
        ? ObjectPatch<SchemaInput<TSchema>, TShape>
        : never
    : never;

/** Declaration of a single expression index over one or more document fields. */
export interface IndexDefinition {
  /** Dotted field paths to index, e.g. `["status"]` or `["address.city"]`. */
  fields: string[];
  /** Whether the index enforces uniqueness. Defaults to `false`. */
  unique?: boolean;
}

/** An index declaration: a bare field path or a full definition. */
export type IndexInput = string | IndexDefinition;

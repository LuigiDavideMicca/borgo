// Typed form input: a schema says what each field of a form is, and parsing
// the form against it gives a typed object, or an error for each field that
// is wrong - to return from the action as the page's actionData, which the
// page shows beside the field. The same on an enhanced post and on a post
// without JavaScript, since both reach the action as the same form data.
//
//   const task = defineForm({
//     title: field.text({ min: 1, max: 200 }),
//     due: field.date({ optional: true }),
//     done: field.checkbox(),
//   });
//
//   export const actions = {
//     create: async ({ request, api }: ActionContext) => {
//       const form = await task.parse(request);
//       if (!form.ok) return form.failure;
//       await api("POST /api/tasks", { body: form.data });
//       return redirect("/tasks");
//     },
//   };

import type { RuleRefusal } from "./rules";

// one field: what it reads from the form, and what it gives
export type Field<T> = {
  readonly kind: string;
  // the value of the field in the form: every entry under its name
  readonly read: (entries: FormDataEntryValue[], messages: FormMessages) => { ok: true; value: T } | { ok: false; error: string };
};

export type FormSchema = Readonly<Record<string, Field<unknown>>>;

// what parsing gives for a schema: each field's type
export type FormValues<S extends FormSchema> = { [K in keyof S]: S[K] extends Field<infer T> ? T : never };

// what a failed parse hands back, for the action to return as actionData: an
// error for each field that was wrong, and what was sent - text only, never a
// file - so the form is filled again as it was, with JavaScript or without
export type FormFailure<S extends FormSchema> = {
  errors: Partial<Record<Extract<keyof S, string>, string>>;
  values: Partial<Record<Extract<keyof S, string>, string | string[]>>;
};

export type FormResult<S extends FormSchema> =
  | { ok: true; data: FormValues<S>; failure?: undefined }
  | { ok: false; data?: undefined; failure: FormFailure<S> };

// the words an error is said in, each replaceable: a site in another language
// passes its own to parse
export type FormMessages = {
  required: string;
  tooShort: (min: number) => string;
  tooLong: (max: number) => string;
  pattern: string;
  notNumber: string;
  notWhole: string;
  tooSmall: (min: number) => string;
  tooLarge: (max: number) => string;
  notEmail: string;
  notUrl: string;
  notDate: string;
  notOption: string;
  tooMany: (max: number) => string;
  tooFew: (min: number) => string;
  fileTooLarge: (max: number) => string;
  fileType: (types: readonly string[]) => string;
};

export const DEFAULT_FORM_MESSAGES: FormMessages = {
  required: "This field is required.",
  tooShort: (min) => `Use at least ${min} character${min === 1 ? "" : "s"}.`,
  tooLong: (max) => `Use at most ${max} character${max === 1 ? "" : "s"}.`,
  pattern: "This is not in the expected format.",
  notNumber: "Enter a number.",
  notWhole: "Enter a whole number.",
  tooSmall: (min) => `Enter ${min} or more.`,
  tooLarge: (max) => `Enter ${max} or less.`,
  notEmail: "Enter an email address.",
  notUrl: "Enter an address that starts with https:// or http://.",
  notDate: "Enter a date.",
  notOption: "Choose one of the options.",
  tooMany: (max) => `Choose at most ${max}.`,
  tooFew: (min) => `Choose at least ${min}.`,
  fileTooLarge: (max) => `The file is larger than ${formatBytes(max)}.`,
  fileType: (types) => `The file is not one of: ${types.join(", ")}.`,
};

// A refusal of rules(route), or one of error.codes(), in words: the English
// ones, or a site's own, the same it passes to parse
export function formMessage([code, limit = 0]: RuleRefusal, messages: Partial<FormMessages> = {}): string {
  const said = messages[code] ?? DEFAULT_FORM_MESSAGES[code];
  return typeof said === "string" ? said : said(limit);
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} bytes`;
}

type Ok<T> = { ok: true; value: T };
type Bad = { ok: false; error: string };
const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
const bad = (error: string): Bad => ({ ok: false, error });

// the one string a single-valued field reads: the first entry, if it is text
function text(entries: FormDataEntryValue[]): string | undefined {
  const first = entries[0];
  return typeof first === "string" ? first : undefined;
}

type Optional<O> = O extends { optional: true } ? undefined : never;

export type TextOptions = { optional?: boolean; min?: number; max?: number; pattern?: RegExp; trim?: boolean };
export type NumberOptions = { optional?: boolean; min?: number; max?: number; integer?: boolean };
export type ChoiceOptions = { optional?: boolean };
export type ListOptions = { min?: number; max?: number };
export type FileOptions = { optional?: boolean; maxSize?: number; types?: readonly string[] };

function checkLength(label: string, o: { min?: number; max?: number }) {
  for (const [name, v] of Object.entries({ min: o.min, max: o.max })) {
    if (v !== undefined && (!Number.isInteger(v) || v < 0)) throw new Error(`field.${label}({ ${name} }) is a whole number of 0 or more`);
  }
}

// a text field: trimmed by default, "" is no value
function textField<O extends TextOptions>(kind: string, options: O, check?: (s: string, m: FormMessages) => string | null): Field<string | Optional<O>> {
  checkLength(kind, options);
  const { optional = false, min, max, pattern, trim = true } = options;
  // a cap of its own past which nothing is read, whatever max says: an
  // action is no place for a megabyte in one field
  const cap = max ?? 100_000;
  return {
    kind,
    read: (entries, m) => {
      const raw = text(entries);
      const value = raw === undefined ? "" : trim ? raw.trim() : raw;
      if (value === "") return optional ? ok(undefined as Optional<O>) : bad(m.required);
      // a NUL (U+0000) is in nothing a person types, and Postgres refuses it
      // in text: refused here as Go's Bind refuses it (bind_nul.go), with the
      // words of a value not in the expected format
      if (value.includes("\u0000")) return bad(m.pattern);
      // a line break of a textarea travels as two characters and is one of
      // the maxLength the browser counted
      const length = [...value].length - (value.split("\r\n").length - 1);
      if (min !== undefined && length < min) return bad(m.tooShort(min));
      if (length > cap) return bad(m.tooLong(cap));
      if (pattern) {
        // with the g or the y flag a RegExp goes on from where it last matched
        pattern.lastIndex = 0;
        if (!pattern.test(value)) return bad(m.pattern);
      }
      const refused = check?.(value, m);
      return refused ? bad(refused) : ok(value);
    },
  };
}

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

// the longest text a number field reads: a double has 17 significant digits,
// and a number input never sends hundreds of them
const MAX_NUMBER_TEXT = 256;

// The fields a schema is made of. Each reads the entries of its name in the
// form data the way a browser sends them: a text input's string, a checkbox's
// "on" or nothing, every checked box of a group, a file input's File.
export const field = {
  // text, trimmed: "" is no value, and a required field without one is an error
  text: <O extends TextOptions = {}>(options: O = {} as O): Field<string | Optional<O>> => textField("text", options),
  email: <O extends Omit<TextOptions, "pattern"> = {}>(options: O = {} as O): Field<string | Optional<O>> =>
    textField("email", { max: 254, ...options }, (s, m) => (EMAIL.test(s) ? null : m.notEmail)),
  // an http or https address; any other scheme, javascript: first, is refused
  url: <O extends Omit<TextOptions, "pattern"> = {}>(options: O = {} as O): Field<string | Optional<O>> =>
    textField("url", { max: 2048, ...options }, (s, m) => {
      try {
        const u = new URL(s);
        return u.protocol === "https:" || u.protocol === "http:" ? null : m.notUrl;
      } catch {
        return m.notUrl;
      }
    }),
  number: <O extends NumberOptions = {}>(options: O = {} as O): Field<number | Optional<O>> => {
    const { optional = false, min, max, integer = false } = options;
    return {
      kind: "number",
      read: (entries, m) => {
        const raw = text(entries)?.trim() ?? "";
        if (raw === "") return optional ? ok(undefined as Optional<O>) : bad(m.required);
        // what an <input type="number"> sends: no hex, no exponent games, no
        // Infinity. Never longer than a number is written, and read by a
        // pattern that has one way to match a run of digits: `\d+\.?\d*`
        // had many, and a megabyte of digits with a letter at its end took
        // the render service minutes to refuse
        if (raw.length > MAX_NUMBER_TEXT || !/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return bad(m.notNumber);
        const n = Number(raw);
        if (!Number.isFinite(n)) return bad(m.notNumber);
        if (integer && !Number.isSafeInteger(n)) return bad(m.notWhole);
        if (min !== undefined && n < min) return bad(m.tooSmall(min));
        if (max !== undefined && n > max) return bad(m.tooLarge(max));
        return ok(n);
      },
    };
  },
  // a checkbox: true when the form sent the field at all, whatever its value
  checkbox: (): Field<boolean> => ({ kind: "checkbox", read: (entries) => ok(entries.length > 0 && text(entries) !== undefined) }),
  // a date of <input type="date">: YYYY-MM-DD, kept as that string, checked to be a day of the calendar
  date: <O extends ChoiceOptions = {}>(options: O = {} as O): Field<string | Optional<O>> => {
    const { optional = false } = options;
    return {
      kind: "date",
      read: (entries, m) => {
        const raw = text(entries)?.trim() ?? "";
        if (raw === "") return optional ? ok(undefined as Optional<O>) : bad(m.required);
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
        if (!match) return bad(m.notDate);
        const [, y, mo, d] = match.map(Number) as [number, number, number, number];
        const day = new Date(Date.UTC(y, mo - 1, d));
        if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return bad(m.notDate);
        return ok(raw);
      },
    };
  },
  // one of a list of values, as a <select> or a group of radio buttons sends it
  choice: <const V extends string, O extends ChoiceOptions = {}>(values: readonly V[], options: O = {} as O): Field<V | Optional<O>> => {
    if (!Array.isArray(values) || values.length === 0) throw new Error("field.choice(values) is a list of the values the form may send");
    const { optional = false } = options;
    return {
      kind: "choice",
      read: (entries, m) => {
        const raw = text(entries) ?? "";
        if (raw === "") return optional ? ok(undefined as Optional<O>) : bad(m.required);
        return (values as readonly string[]).includes(raw) ? ok(raw as V) : bad(m.notOption);
      },
    };
  },
  // every value sent under the name - a group of checkboxes, a <select multiple> - each one of values
  choices: <const V extends string>(values: readonly V[], options: ListOptions = {}): Field<V[]> => {
    if (!Array.isArray(values) || values.length === 0) throw new Error("field.choices(values) is a list of the values the form may send");
    checkLength("choices", options);
    const { min = 0, max = values.length } = options;
    return {
      kind: "choices",
      read: (entries, m) => {
        const sent = entries.filter((e): e is string => typeof e === "string");
        if (sent.some((v) => !(values as readonly string[]).includes(v))) return bad(m.notOption);
        const unique = [...new Set(sent)] as V[];
        if (unique.length < min) return bad(min === 1 ? m.required : m.tooFew(min));
        if (unique.length > max) return bad(m.tooMany(max));
        return ok(unique);
      },
    };
  },
  // a file of <input type="file">, with enctype="multipart/form-data": a file
  // input left empty is no value. types are checked against what the browser
  // said the file is, which is a claim: the Go side sniffs the bytes again
  // when it stores it (borgo.Uploads)
  file: <O extends FileOptions = {}>(options: O = {} as O): Field<File | Optional<O>> => {
    const { optional = false, maxSize, types } = options;
    if (maxSize !== undefined && (!Number.isInteger(maxSize) || maxSize <= 0)) throw new Error("field.file({ maxSize }) is a whole number of bytes above 0");
    return {
      kind: "file",
      read: (entries, m) => {
        const first = entries[0];
        const file = typeof first === "object" && first !== null && typeof (first as Blob).size === "number" ? (first as File) : null;
        if (!file || (file.size === 0 && !file.name)) return optional ? ok(undefined as Optional<O>) : bad(m.required);
        if (maxSize !== undefined && file.size > maxSize) return bad(m.fileTooLarge(maxSize));
        if (types && !types.some((t) => t.toLowerCase() === (file.type || "").split(";")[0]!.trim().toLowerCase())) return bad(m.fileType(types));
        return ok(file);
      },
    };
  },
};

export type Form<S extends FormSchema> = {
  readonly schema: S;
  // the form of a request, or form data already read: its values, typed, or
  // an error for each field that is wrong. Fields the schema does not name
  // are dropped, the csrf field among them
  parse(input: Request | FormData, messages?: Partial<FormMessages>): Promise<FormResult<S>>;
  // the same of form data at hand, at once: in the browser, before it is
  // sent. What the action's own parse says is what counts
  check(input: FormData, messages?: Partial<FormMessages>): FormResult<S>;
  // what is wrong with one field, or null: value is what the input holds - its
  // text, true for a checked box, an array for a group, a File
  checkField(name: Extract<keyof S, string>, value: unknown, messages?: Partial<FormMessages>): string | null;
};

// a value a component holds, as the entries the form would send for it
function entriesOf(value: unknown): FormDataEntryValue[] {
  if (Array.isArray(value)) return value.flatMap(entriesOf);
  if (value === undefined || value === null || value === false) return [];
  if (value === true) return ["on"];
  return [typeof value === "object" ? (value as File) : String(value)];
}

// A schema of the fields of a form. parse reads a request or its form data
// and gives the typed values, or the failure to return from the action.
export function defineForm<const S extends FormSchema>(schema: S): Form<S> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new Error("defineForm(schema) is an object of fields: { title: field.text() }");
  for (const [name, f] of Object.entries(schema)) {
    if (!f || typeof f !== "object" || typeof (f as Field<unknown>).read !== "function") {
      throw new Error(`defineForm: "${name}" is not a field - make it with field.text(), field.number(), field.checkbox()...`);
    }
  }
  const form: Form<S> = {
    schema,
    async parse(input, messages) {
      return form.check(input instanceof Request ? await input.formData() : input, messages);
    },
    checkField(name, value, messages) {
      if (!Object.hasOwn(schema, name)) throw new Error(`checkField: the form has no field "${name}"`);
      const read = schema[name]!.read(entriesOf(value), { ...DEFAULT_FORM_MESSAGES, ...messages });
      return read.ok ? null : read.error;
    },
    check(data, messages) {
      const words = { ...DEFAULT_FORM_MESSAGES, ...messages };
      const out: Record<string, unknown> = {};
      const errors: Record<string, string> = {};
      const values: Record<string, string | string[]> = {};
      for (const [name, f] of Object.entries(schema)) {
        const entries = data.getAll(name);
        const sent = entries.filter((e): e is string => typeof e === "string");
        if (sent.length === 1) values[name] = sent[0]!.slice(0, 10_000);
        else if (sent.length > 1) values[name] = sent.slice(0, 1000).map((v) => v.slice(0, 10_000));
        const read = f.read(entries, words);
        if (read.ok) out[name] = read.value;
        else errors[name] = read.error;
      }
      if (Object.keys(errors).length > 0) {
        return { ok: false, failure: { errors, values } as FormFailure<S> };
      }
      return { ok: true, data: out as FormValues<S> };
    },
  };
  return form;
}

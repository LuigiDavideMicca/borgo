export type Label = { text: string; tags?: string[] };
export const shown = (label: Label) => `${label.text} (${(label.tags ?? []).join(", ")})`;

export function Fails(): never {
  throw new Error("the part broke");
}

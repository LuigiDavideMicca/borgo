import { expect, test } from "bun:test";
import { boundaryToken } from "../src/boundaries";

// a byte is one of 256 and a letter one of 36: 256 is not a multiple of 36, so
// a byte taken modulo 36 gave the first four letters once more often than the
// others. Bytes from 252 up are drawn again, and every letter is as likely

test("a token is eight letters of the thirty-six", () => {
  for (let i = 0; i < 200; i++) expect(boundaryToken()).toMatch(/^[0-9a-z]{8}$/);
});

test("a byte past the last whole run of thirty-six is drawn again, not folded", () => {
  const real = crypto.getRandomValues;
  // 252..255 would fold to 0..3; then the bytes that are kept
  const feed = [252, 253, 254, 255, 0, 35, 36, 251, 1, 2, 3, 4, 255, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9];
  let at = 0;
  crypto.getRandomValues = ((array: Uint8Array) => {
    for (let i = 0; i < array.length; i++) array[i] = feed[at++ % feed.length];
    return array;
  }) as typeof crypto.getRandomValues;
  try {
    // 0, 35, 36 % 36 = 0, 251 % 36 = 35, 1, 2, 3, 4
    expect(boundaryToken()).toBe("0z0z1234");
  } finally {
    crypto.getRandomValues = real;
  }
});

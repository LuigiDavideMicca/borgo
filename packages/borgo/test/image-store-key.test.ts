import { expect, test } from "bun:test";
import { runtimeSourceRefusal } from "../src/images";

// storage.ValidKey is what /_image reads a key with: a key <Image> takes and
// the front refuses is a picture drawn into the page that answers 400
test("a key of the store <Image> takes is one storage.ValidKey takes", () => {
  for (const key of ["avatars/0f3a", "a/b/c.d-e_f", "console/x", "com/x", "lpt10/x", Array.from({ length: 16 }, () => "a").join("/")]) {
    expect(runtimeSourceRefusal(`store:${key}`)).toBeNull();
  }
  for (const key of ["con/x", "x/NUL", "aux.jpg", "prn", "com1/a", "LPT9.txt", "conin$", "a/CONOUT$", Array.from({ length: 17 }, () => "a").join("/"), "", "a//b", ".a", "a.", "a b"]) {
    expect(runtimeSourceRefusal(`store:${key}`)).not.toBeNull();
  }
});

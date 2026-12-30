"use client";
import { useEffect, useState } from "react";
import { CsrfField, Image, ThemeToggle, subscribe, useLanguage, useSite, useT, useTheme } from "borgo-framework";
import harbour from "@/images/harbour.jpg";

// what borgo's own components and hooks read of what an entry registers, drawn by the server and drawn again at a click
export function All() {
  const [n, setN] = useState(0);
  const t = useT();
  useEffect(() => {
    const held = [subscribe("one", () => {}, { shared: true }), subscribe("two", () => {}, { shared: true })];
    return () => held.forEach((one) => one.close());
  }, []);
  return (
    <section>
      <button className="press" onClick={() => setN(n + 1)}>
        {t("pressed", { n })}
      </button>
      <Image className="remote" src={`https://media.test/uploads/${n}.jpg`} alt="" width={64} height={64} />
      <Image className="named" src={`/photos/${n}.jpg`} alt="" width={64} height={64} />
      <Image className="made" src={harbour} alt="" width={64 + n} />
      <ThemeToggle />
      <p>
        {useLanguage().lang} {useTheme().theme} {(useSite().data as { brand: string }).brand}
      </p>
      <form method="post">
        <CsrfField />
      </form>
    </section>
  );
}

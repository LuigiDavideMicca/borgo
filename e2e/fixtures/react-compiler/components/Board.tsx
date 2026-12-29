"use client";
import { useState, type ReactNode } from "react";
import { drawn } from "../lib/drawn";

export default function Card({ text }: { text: string }) {
  drawn("Card");
  return <li className="card">{text}</li>;
}

export const Board = ({ title, cards, children }: { title: string; cards: string[]; children?: ReactNode }) => {
  const [open, setOpen] = useState(0);
  return (
    <section className="board">
      <button onClick={() => setOpen((n) => n + 1)}>
        {title} {open}
      </button>
      <ul>
        {cards.map((text) => (
          <Card key={text} text={text} />
        ))}
      </ul>
      <div className="inside">{children}</div>
    </section>
  );
};

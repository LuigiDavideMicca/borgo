import { useState } from "react";
import { api, ApiError, formMessage, type RuleRefusal } from "borgo-framework";
import { rules } from "../.borgo/rules";

const order = rules("POST /api/orders");
const said = (codes: Record<string, RuleRefusal | undefined>) => Object.entries(codes).map(([name, refusal]) => `${name}: ${formMessage(refusal!)}`).join(" | ");

export default function Order() {
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [here, setHere] = useState("");
  const [there, setThere] = useState("");
  const body = { email, note, lines: [{ name: "" }] };
  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    const checked = order.check(body);
    setHere(checked.ok ? "fine" : said(checked.errors));
    // sent all the same: a page is not who decides
    try {
      setThere("placed for " + (await api("POST /api/orders", { body })).email);
    } catch (error) {
      setThere(error instanceof ApiError ? said(error.codes()) : String(error));
    }
  };
  return (
    <main>
      <h1>Order</h1>
      <form onSubmit={send}>
        <input id="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input id="note" value={note} onChange={(e) => setNote(e.target.value)} />
        <button>Order</button>
      </form>
      <p id="typing">{order.checkField("email", email)?.[0] ?? "fine"}</p>
      <p id="here">{here}</p>
      <p id="there">{there}</p>
      <a href="/plain">plain</a>
    </main>
  );
}

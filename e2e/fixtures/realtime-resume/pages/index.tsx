import { useEffect, useState } from "react";
import { resubscribe, subscribe } from "borgo-framework";

// everything the subscription was told, in the order it was told: an event as
// "message:<n>", an open as "open:<reconnected>:<recovered>". The relay's own
// __count, which comes with every join and leave, is not the room's and is left out
export default function Room() {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    const said: string[] = [];
    const add = (line: string) => {
      said.push(line);
      setLines([...said]);
    };
    const hooks = window as unknown as { __said: string[]; __resubscribe: () => void };
    hooks.__said = said;
    hooks.__resubscribe = resubscribe;
    const told = (event: string, data: unknown) => {
      if (event !== "__count") add(`${event}:${(data as { n: number }).n}`);
    };
    const channel = subscribe("room:1", told, {
      resume: true,
      onOpen: ({ reconnected, recovered }) => add(`open:${reconnected}:${recovered}`),
      onRefused: () => add("refused"),
    });
    return () => channel.close();
  }, []);
  return (
    <main>
      <h1>Room</h1>
      <ol id="said">
        {lines.map((line, at) => (
          <li key={at}>{line}</li>
        ))}
      </ol>
    </main>
  );
}

import { createContext, useContext, useId, useState } from "react";
import { drawn } from "./drawn";
import { useSort, type SortKey } from "./use-sort";

export type Item = { id: number; name: string };

const Dense = createContext({ dense: false });

function Head({ up, onSort }: { up: boolean; onSort: (key: SortKey) => void }) {
  drawn("Head");
  return (
    <thead>
      <tr>
        <th>
          <button id="by-name" onClick={() => onSort("name")}>
            name {up ? "\u2191" : "\u2193"}
          </button>
        </th>
      </tr>
    </thead>
  );
}

// text as jsx has it: entities, a line break between words, an accent
function Row({ item, chosen, onChoose }: { item: Item; chosen: boolean; onChoose: (id: number) => void }) {
  drawn("Row");
  const { dense } = useContext(Dense);
  return (
    <tr data-row={item.id} data-chosen={chosen ? "yes" : undefined} data-dense={dense} onClick={() => onChoose(item.id)}>
      <td>
        {item.name} &middot; caff&egrave; {"<"}
        {item.id}
        {">"} ROW-0
      </td>
    </tr>
  );
}

export function Table({ items }: { items: Item[] }) {
  drawn("Table");
  const id = useId();
  const [note, setNote] = useState("");
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState<number | null>(null);
  const { key, up, toggle } = useSort();
  const shown = items.filter((item) => item.name.includes(filter)).sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (up ? 1 : -1));
  const prefs = { dense: items.length > 100 };
  return (
    <Dense.Provider value={prefs}>
      <label htmlFor={id}>note</label>
      <input id={id} className="note" value={note} onChange={(e) => setNote(e.target.value)} />
      <input className="filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <p className="said">
        {note.length} letters, {shown.length} rows, TABLE-0
      </p>
      <table>
        <Head up={up} onSort={toggle} />
        <tbody>
          {shown.map((item) => (
            <Row key={item.id} item={item} chosen={item.id === chosen} onChoose={setChosen} />
          ))}
        </tbody>
      </table>
    </Dense.Provider>
  );
}

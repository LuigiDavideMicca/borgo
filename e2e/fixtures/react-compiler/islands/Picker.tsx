import { useState } from "react";
import { drawn } from "../lib/drawn";

const Item = ({ word, onPick }: { word: string; onPick: (word: string) => void }) => (
  drawn("Item"), (
    <li>
      <button onClick={() => onPick(word)}>{word}</button>
    </li>
  )
);

const Picker = ({ words = [] }: { words?: string[] }) => {
  const [picked, setPicked] = useState("nothing");
  const [clicks, setClicks] = useState(0);
  const pick = (word: string) => setPicked(word);
  return (
    <div className="picker">
      <button className="more" onClick={() => setClicks(clicks + 1)}>
        clicked {clicks}
      </button>
      <p>picked {picked}</p>
      <ul>
        {words.map((word) => (
          <Item key={word} word={word} onPick={pick} />
        ))}
      </ul>
    </div>
  );
};

export default Picker;

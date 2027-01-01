export const hydrate = false;

let drawn = 0;

function Rows() {
  return (
    <ul>
      {["a", "b"].map((name) => (
        <li>{name}</li>
      ))}
    </ul>
  );
}

function Says() {
  console.log("Says is drawn");
  return <p>{++drawn} times</p>;
}

export default function Faults() {
  return (
    <main>
      <Rows />
      <Says />
    </main>
  );
}

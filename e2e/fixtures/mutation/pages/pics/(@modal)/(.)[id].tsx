import { useMutation } from "borgo-framework/mutation";

export default function Modal({ id }: { id: string }) {
  const add = useMutation("POST /api/tasks");
  return (
    <div id="modal">
      <h2>Pic {id}</h2>
      <button id="modal-add" onClick={() => void add.run({ body: { title: "m" } })}>add</button>
    </div>
  );
}

// no javascript of its own, and a copy shared by the front's cache: the
// vitals script is in it all the same, under each answer's own nonce
export const hydrate = false;
export const revalidate = 60;

export default function Plain() {
  return <h1>Plain</h1>;
}
